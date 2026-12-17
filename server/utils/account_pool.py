"""Local, single-user scheduler for authorized Chat Completions accounts."""

import getpass
import http.client
import json
import math
import os
import re
import secrets
import sys
import tempfile
import threading
import time
import warnings
from collections import Counter, deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

POOL_PREFIX = '/internal/pool'
QUEUE_TIMEOUT = 60.0


def queue_deadline(headers):
    # Leave time for a local error response before the caller's read timeout.
    budget = QUEUE_TIMEOUT
    for name in ('X-PDF2zh-Read-Timeout', 'X-Stainless-Read-Timeout'):
        try:
            seconds = float(headers.get(name))
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(seconds) and seconds > 0:
            budget = min(budget, seconds - min(1.0, seconds * .1))
    return time.monotonic() + budget


def take_pool_keys(env):
    # Remove these before any environment checks or engine subprocesses run.
    keys = {k: env.pop(k) for k in tuple(env) if k.upper().startswith('ZOTERO_POOL_KEY_')}

    def resolve(name):
        if keys.get(name):
            return keys[name]
        if not sys.stdin or not sys.stdin.isatty():
            return ''
        try:
            with warnings.catch_warnings():
                warnings.simplefilter('error', getpass.GetPassWarning)
                return getpass.getpass(f'请输入 {name}（输入时不显示） / API key: ')
        except (getpass.GetPassWarning, EOFError, KeyboardInterrupt, OSError):
            return ''

    return resolve


@dataclass
class Charge:
    started: float
    tokens: int
    probe_account: bool = False
    probe_group: bool = False


@dataclass
class ProbeRetry:
    # Temporary delays must not look like new authentication or quota refusals.
    until: float = 0.0
    backoff: float = 0.0

    def finish(self, now, *, confirmed, success, rate_limited):
        if confirmed or success:
            self.until = self.backoff = 0.0
            return now + 300 if confirmed else 0.0
        if not rate_limited:  # A 429 already has a group-wide Retry-After.
            self.backoff = min(60, max(5, self.backoff * 2))
            self.until = now + self.backoff
        # Keep the single-probe gate due while the temporary delay is in force.
        return now


class QuotaWindow:
    """One rolling minute per billing group. Caller holds AccountPools.changed."""

    def __init__(self, concurrency, rpm=0, tpm=0):
        self.concurrency, self.rpm, self.tpm = concurrency, rpm, tpm
        self.active = 0
        self.history = deque()
        self.tokens = 0
        self.resume = 0
        self.exhausted = 0.0  # Monotonic deadline. Once due, allow one probe.
        self.probe_retry = ProbeRetry()

    def available(self, now, tokens):
        while self.history and self.history[0].started + 60 <= now:
            self.tokens -= self.history.popleft().tokens
        return not (
            self.active >= self.concurrency
            or self.exhausted and (now < self.exhausted or self.active)
            or now < self.resume
            or now < self.probe_retry.until
            or self.rpm
            and len(self.history) >= self.rpm
            or self.tpm
            and self.tokens + tokens > self.tpm
        )

    def reserve(self, now, tokens):
        if not self.available(now, tokens):
            return None
        charge = Charge(now, tokens)
        self.active += 1
        if self.rpm or self.tpm:
            self.history.append(charge)
            self.tokens += tokens
        return charge

    def finish(self, charge, actual):
        self.active -= 1
        if actual is not None and self.history and charge.started >= self.history[0].started:
            self.tokens += actual - charge.tokens
            charge.tokens = actual


@dataclass
class Account:
    name: str
    endpoint: object
    key: str = field(repr=False)
    group: QuotaWindow
    concurrency: int
    active: int = 0
    disabled: float = 0.0
    last_used: int = 0
    probe_retry: ProbeRetry = field(default_factory=ProbeRetry)

    def resume_at(self):
        return max(self.disabled, self.probe_retry.until, self.group.exhausted,
                   self.group.probe_retry.until, self.group.resume)

    def ready(self, now):
        return (self.active < self.concurrency and now >= self.probe_retry.until
                and (not self.disabled or (now >= self.disabled and not self.active)))

    def send(self, body):
        # A fresh connection has no shared cookies, ambient proxy or redirect policy.
        url = self.endpoint
        transport = http.client.HTTPSConnection if url.scheme == 'https' else http.client.HTTPConnection
        client = transport(url.hostname, url.port, timeout=120)
        try:
            client.request(
                'POST',
                url.path.rstrip('/') + '/chat/completions',
                body,
                {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + self.key,
                },
            )
            response = client.getresponse()
            content = response.read(16 * 1024 * 1024 + 1)
            if len(content) > 16 * 1024 * 1024:
                raise ValueError('Oversized model response')
            return response.status, response.headers, content
        finally:
            client.close()


@dataclass(frozen=True)
class PoolMembers:
    name: str
    accounts: tuple[str, ...]
    shared: tuple[str, ...]


@dataclass(frozen=True)
class Plan:
    name: str
    model: str
    members: tuple
    split: bool
    output_tokens: int
    library: int
    pools: tuple[PoolMembers, ...]


def _id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', value):
        raise ValueError('账号池 ID 无效。')
    return value


def _positive(value, maximum=10**12):
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError('账号池的额度、并发数和资料库编号必须为正整数。')
    return value


def _fields(obj, required, optional=()):
    if (
        not isinstance(obj, dict)
        or not set(required) <= obj.keys()
        or obj.keys() - set(required) - set(optional)
    ):
        raise ValueError('账号池配置缺少必要字段或含有未知字段。')


def _unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('账号池配置含有重复字段。')
    return result


class AccountPools:
    @classmethod
    def load(cls, folder, *, host='127.0.0.1', port=None, key_resolver=None):
        path = Path(folder) / 'account_pools.json'
        if not path.is_file():
            return None
        try:
            config = json.loads(path.read_text(encoding='utf-8-sig'), object_pairs_hook=_unique_fields)
            return cls(config, host=host, port=port, key_resolver=key_resolver)
        except (ValueError, KeyError, TypeError, AttributeError, OSError):
            raise ValueError('请检查 config/account_pools.json、配额组、资料库和密钥环境变量。') from None

    def __init__(self, config, *, host='127.0.0.1', port=None, key_resolver=None):
        _fields(config, ('quotaGroups', 'accounts', 'pools'), ('layoutConcurrency',))
        self.layout_concurrency = _positive(config.get('layoutConcurrency', 1), 2)
        # Use only the server's bind address. Never derive a callback URL from an upload's Host header.
        address = {'127.0.0.1': '127.0.0.1', 'localhost': '127.0.0.1', '::1': '[::1]'}[host]
        self.origin = f'http://{address}:{_positive(port, 65535)}' if port is not None else None
        self.client_token = secrets.token_urlsafe(32)
        self.jobs = {}
        self.changed = threading.Condition()
        self.bound = Counter()
        self.waiters = deque()
        self.turn = 0
        groups = {}
        for name, group in config['quotaGroups'].items():
            _fields(group, ('concurrency',), ('rpm', 'tpm'))
            groups[_id(name)] = QuotaWindow(
                _positive(group['concurrency'], 256),
                **{k: _positive(group[k]) for k in ('rpm', 'tpm') if k in group},
            )
        self.accounts = {}
        for name, account in config['accounts'].items():
            _fields(account, ('quotaGroupId', 'apiKeyEnv', 'baseUrl'), ('concurrency',))
            env = account['apiKeyEnv']
            if not re.fullmatch(r'ZOTERO_POOL_KEY_[A-Z0-9_]+', env):
                raise ValueError('账号池密钥变量名必须以 ZOTERO_POOL_KEY_ 开头。')
            key = ((key_resolver or os.environ.get)(env) or '').strip()
            raw_url = account['baseUrl']
            if not isinstance(raw_url, str) or not raw_url.isprintable() or ' ' in raw_url:
                raise ValueError('账号池服务地址无效。')
            url = urlsplit(raw_url)
            if (
                not key
                or not key.isascii()
                or not key.isprintable()
                or not url.hostname
                or not url.path.isascii()
                or re.search(r'%(?![0-9a-fA-F]{2})', url.path)
                or url.username is not None
                or url.password is not None
                or url.query
                or url.fragment
                or url.port == 0
                or (
                    url.scheme != 'https'
                    and not (url.scheme == 'http' and url.hostname in ('127.0.0.1', '::1', 'localhost'))
                )
            ):
                raise ValueError('账号池密钥或服务地址无效。')
            group = groups[account['quotaGroupId']]
            if any(other.key == key for other in self.accounts.values()):
                raise ValueError('同一凭据请复用同一个账号 ID。')
            self.accounts[_id(name)] = Account(
                name, url, key, group, _positive(account.get('concurrency', group.concurrency), 256)
            )
        self.pools = {}
        for name, pool in config['pools'].items():
            _fields(pool, ('model', 'accounts', 'libraryIds'), ('allowBatchSplit', 'maxOutputTokens'))
            if (
                not isinstance(pool['model'], str)
                or not pool['model'].strip()
                or pool['model'] != pool['model'].strip()
                or not pool['model'].isprintable()
                or not isinstance(pool['accounts'], list)
                or not pool['accounts']
                or len(set(pool['accounts'])) != len(pool['accounts'])
                or not isinstance(pool['libraryIds'], list)
                or not pool['libraryIds']
                or type(pool.get('allowBatchSplit', False)) is not bool
            ):
                raise ValueError('请指定账号池的模型、成员和授权资料库。')
            for library in pool['libraryIds']:
                _positive(library)
            members = tuple(self.accounts[n] for n in pool['accounts'])
            if any(a.group.tpm for a in members) and 'maxOutputTokens' not in pool:
                raise ValueError('启用 TPM 时需要设置 maxOutputTokens。')
            if 'maxOutputTokens' in pool:
                _positive(pool['maxOutputTokens'])
            self.pools[_id(name)] = pool, members
        if not self.pools:
            raise ValueError('未配置账号池。')

    @contextmanager
    def publish_client_token(self, folder=None):
        # Per-user, per-listener, atomically replaced on every start. Never put
        # the token in port discovery, task metadata, command lines or logs.
        folder = Path(folder) if folder else Path.home() / '.zotero-pdf2zh'
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        target = folder / f'pool-{urlsplit(self.origin).port}.token'
        stream = tempfile.NamedTemporaryFile('w', dir=folder, delete=False, encoding='ascii')
        temp = Path(stream.name)
        try:
            with stream:
                stream.write(self.client_token)
            os.replace(temp, target)
            yield target
        finally:
            temp.unlink(missing_ok=True)
            try:
                if secrets.compare_digest(target.read_bytes(), self.client_token.encode('ascii')):
                    target.unlink()
            except OSError:
                pass

    def accepts_client(self, header):
        return header.isascii() and secrets.compare_digest(header, 'Bearer ' + self.client_token)

    def active_snapshots(self, ids):
        with self.changed:
            return {key: self.jobs[key].snapshot() for key in ids if key in self.jobs}

    def catalog(self):
        return [
            {'id': name, 'model': pool['model'], 'memberCount': len(members), 'libraryIds': pool['libraryIds'],
             'allowBatchSplit': pool.get('allowBatchSplit', False)}
            for name, (pool, members) in self.pools.items()
        ]

    def select(self, request):
        _fields(request, ('libraryId', 'splitBatches'), ('id', 'ids'))
        if ('id' in request) == ('ids' in request):
            raise ValueError('请指定一个账号池 ID 或一组账号池 ID。')
        names = [request['id']] if 'id' in request else request['ids']
        if not isinstance(names, list) or not names or len(names) > len(self.pools):
            raise ValueError('账号池列表无效。')
        names = [_id(name) for name in names]
        if len(set(names)) != len(names):
            raise ValueError('请勿重复指定账号池。')
        library, split = _positive(request['libraryId']), request['splitBatches']
        if type(split) is not bool or (len(names) > 1 and not split):
            raise ValueError('同时使用多个账号池需要开启正文分流。')

        accounts, pools, limits, models = {}, [], [], set()
        for name in names:
            if name not in self.pools:
                raise ValueError(f'账号池 {name} 不存在。')
            pool, members = self.pools[name]
            if library not in pool['libraryIds']:
                raise ValueError(f'账号池 {name} 未授权该资料库。')
            if split and not pool.get('allowBatchSplit'):
                raise ValueError(f'账号池 {name} 未授权正文分流。')
            models.add(pool['model'])
            if 'maxOutputTokens' in pool:
                limits.append(pool['maxOutputTokens'])
            # The first selected pool owns the usage row. Reuse the same Account
            # and QuotaWindow objects across pools, concurrent PDFs and retries.
            owned, shared = [], []
            for account in members:
                if account.name in accounts:
                    shared.append(account.name)
                else:
                    accounts[account.name] = account
                    owned.append(account.name)
            pools.append(PoolMembers(name, tuple(owned), tuple(shared)))
        if len(models) != 1:
            raise ValueError('所选账号池必须使用同一模型。')
        return Plan('+'.join(names), models.pop(), tuple(accounts.values()), split,
                    min(limits, default=0), library, tuple(pools))

    @contextmanager
    def job(self, plan, task_id):
        with self.changed:
            if not self.origin or _id(task_id) in self.jobs:
                raise ValueError('账号池需要有效的服务端口和唯一的任务编号。')
            now = time.monotonic()
            available = [a for a in plan.members if a.disabled <= now and a.group.exhausted <= now]
            if not available:
                raise ValueError('账号池暂无可用账号，请检查鉴权和配额。')
            primary = min(
                available,
                key=lambda a: (max(0, a.resume_at() - now), self.bound[a.name], a.active, a.last_used),
            )
            lease = Job(self, plan, primary, task_id)
            self.jobs[task_id] = lease
            self.bound[primary.name] += 1
        try:
            yield lease
        finally:
            with self.changed:
                del self.jobs[task_id]
                lease.cancel()
                self.bound[primary.name] -= 1

    def authenticate(self, task_id, authorization):
        with self.changed:
            job = self.jobs.get(task_id)
            if not job or not authorization.isascii() or not secrets.compare_digest(
                authorization, 'Bearer ' + job.token
            ):
                raise Denied(401, 'invalid_job')
            if job.cancelled:
                raise Denied(409, 'job_cancelled')
            return job

    def active_usage(self, task_id):
        with self.changed:
            job = self.jobs.get(task_id)
            return job.snapshot() if job else None


class Denied(Exception):
    def __init__(self, status, reason, delay=None):
        self.delay = delay
        self.status, self.reason = status, reason


class Job:
    def __init__(self, manager, plan, primary, task_id):
        self.manager, self.plan, self.primary, self.task_id = manager, plan, primary, task_id
        self.base_url = f'{manager.origin}{POOL_PREFIX}/{task_id}/v1'
        self.token = secrets.token_urlsafe(32)
        self.usage = {}
        self.in_flight = Counter()
        self.body_batches = Counter()
        self.reassignments = 0
        self.peak_concurrency = 0
        self.last_grant = {}
        self.cancelled = False
        self.batch_cursor = plan.members.index(primary)

    def snapshot(self):
        # Count each job separately even when several PDFs share a provider.
        with self.manager.changed:
            return {
                'id': self.plan.name, 'libraryId': self.plan.library,
                'pools': [{'id': p.name, 'accounts': list(p.accounts), 'sharedAccounts': list(p.shared)}
                          for p in self.plan.pools],
                'primary': self.primary.name, 'splitBatches': self.plan.split,
                'accounts': {name: dict(counts) for name, counts in self.usage.items()},
                'inFlight': dict(self.in_flight), 'bodyBatches': dict(self.body_batches),
                'peakConcurrency': self.peak_concurrency,
                'reassignments': self.reassignments,
            }

    def cancel(self):
        with self.manager.changed:
            self.cancelled = True
            self.manager.changed.notify_all()

    def _acquire(self, batch, tokens, *, deadline, excluded=(), previous=None):
        manager = self.manager
        members = self.plan.members if batch and self.plan.split else (self.primary,)
        ticket = object()
        with manager.changed:
            choices = tuple(a for a in members if a.name not in excluded)
            entry = (self, ticket, choices, tokens, deadline)
            manager.waiters.append(entry)
            try:
                while not self.cancelled:
                    now = time.monotonic()
                    if now >= deadline:
                        raise Denied(503, 'queue_timeout', 2)
                    healthy = [a for a in choices if a.disabled <= now]
                    if not healthy:
                        raise previous or Denied(401, 'account_disabled')
                    healthy = [a for a in healthy if a.group.exhausted <= now]
                    if not healthy:
                        raise previous or Denied(429, 'insufficient_quota')
                    healthy = [a for a in healthy if not a.group.tpm or tokens <= a.group.tpm]
                    if not healthy:
                        raise previous or Denied(400, 'request_exceeds_tpm')
                    # Rate limits are temporary, even after a previous refusal.
                    remaining = min(a.group.resume for a in healthy) - now
                    if remaining > 60:
                        raise Denied(429, 'rate_limit_exceeded', math.ceil(remaining))
                    for index in range(len(members)):
                        pos = (self.batch_cursor + index) % len(members)
                        account = members[pos]
                        if account not in healthy or not account.ready(now):
                            continue
                        group = account.group
                        if not group.available(now, tokens):
                            continue
                        eligible = (
                            (j, t)
                            for j, t, candidates, size, expires in manager.waiters
                            if not j.cancelled and now < expires
                            and group.available(now, size)
                            and any(
                                a.group is group and a.ready(now)
                                for a in candidates
                            )
                        )
                        # Serve the least recently granted PDF in this quota group.
                        # Ties preserve request order, including multiple batches of one PDF.
                        _, winner = min(eligible, key=lambda pair: pair[0].last_grant.get(group, 0))
                        if winner is not ticket:
                            continue
                        now = time.monotonic()
                        if now >= deadline:
                            raise Denied(503, 'queue_timeout', 2)
                        charge = account.group.reserve(now, tokens)
                        if charge is None:
                            continue
                        if batch and self.plan.split:
                            self.batch_cursor = (pos + 1) % len(members)
                        charge.probe_account = bool(account.disabled)
                        charge.probe_group = bool(group.exhausted)
                        account.active += 1
                        manager.turn += 1
                        self.last_grant[group] = manager.turn
                        account.last_used = manager.turn
                        counter = self.usage.setdefault(account.name, {'requests': 0, 'tokens': 0})
                        counter['requests'] += 1
                        self.in_flight[account.name] += 1
                        self.peak_concurrency = max(self.peak_concurrency, self.in_flight.total())
                        if batch:
                            self.body_batches[account.name] += 1
                        if previous is not None:
                            self.reassignments += 1
                        return account, charge
                    # Capacity changes notify the condition. Timed limits expire
                    # without a notification and may clear just before the deadline.
                    wake_at = deadline
                    for account in choices:
                        resume = account.resume_at()
                        if resume > now:
                            wake_at = min(wake_at, resume)
                        history = account.group.history
                        if history and history[0].started + 60 > now:
                            wake_at = min(wake_at, history[0].started + 60)
                    remaining = wake_at - time.monotonic()
                    if remaining > 0:
                        manager.changed.wait(remaining)
                raise Denied(409, 'job_cancelled')
            finally:
                manager.waiters.remove(entry)
                manager.changed.notify_all()

    def forward(self, data, batch, *, deadline=None):
        if deadline is None:
            deadline = time.monotonic() + QUEUE_TIMEOUT
        if (
            not isinstance(data, dict)
            or data.get('model') != self.plan.model
            or data.get('stream', False) is not False
            or not isinstance(data.get('messages'), list)
            or not data['messages']
            or any(not isinstance(m, dict) or m.get('role') not in ('system', 'user', 'assistant', 'developer')
                   or not isinstance(m.get('content'), str) for m in data['messages'])
        ):
            raise Denied(400, 'invalid_model_request')
        if self.plan.output_tokens:
            data['max_tokens'] = self.plan.output_tokens
        try:
            body = json.dumps(data, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
        except (ValueError, TypeError, RecursionError):
            raise Denied(400, 'invalid_model_request') from None
        # UTF-8 bytes conservatively reserve input tokens without a model-specific tokenizer.
        tokens = len(body) + self.plan.output_tokens
        excluded, previous = set(), None
        while True:
            account, charge = self._acquire(batch, tokens, deadline=deadline, excluded=excluded, previous=previous)
            try:
                return self._send(account, charge, body)
            except Denied as error:
                # Only explicit refusals may be reassigned. A timeout could mean the
                # provider already processed the request. Keep non-body calls pinned.
                if not batch or len(self.plan.pools) < 2 or error.status not in (401, 403, 429):
                    raise
                previous = error
                excluded.add(account.name)
                if error.status == 429:
                    excluded.update(a.name for a in self.plan.members if a.group is account.group)

    def _send(self, account, charge, body):
        actual, disabled, exhausted, delay, success = None, False, False, 0, False
        try:
            status, headers, content = account.send(body)
            try:
                answer = json.loads(content)
            except (ValueError, RecursionError):
                answer = None
            if (status == 200 and isinstance(answer, dict) and isinstance(answer.get('choices'), list)
                    and answer['choices'] and isinstance(answer['choices'][0], dict)):
                success = True
                usage = answer.get('usage')
                total = usage.get('total_tokens') if isinstance(usage, dict) else None
                if type(total) is int and total > 0:
                    actual = total
                return content
            error = answer.get('error') if isinstance(answer, dict) else None
            error = error if isinstance(error, dict) else {}
            codes = {error[k].lower() for k in ('code', 'type') if isinstance(error.get(k), str)}
            exhausted = status == 402 or bool(codes & {
                'insufficient_quota', 'insufficient_balance', 'billing_hard_limit_reached',
                'account_overdue', 'accessdenied.arrearage',
            })
            disabled = status == 401 or (status == 403 and bool(codes & {
                'invalid_api_key', 'authentication_error', 'invalid_token', 'invalid_credentials',
            }))
            if exhausted:
                raise Denied(429, 'insufficient_quota')
            if status == 429:
                delay = _retry_after(headers)
                raise Denied(429, 'rate_limit_exceeded', delay)
            raise Denied(status if 400 <= status < 600 else 502, 'provider_error')
        finally:
            with self.manager.changed:
                account.active -= 1
                self.in_flight[account.name] -= 1
                group = account.group
                now = time.monotonic()
                # An older in-flight success must never reset a newer refusal.
                if disabled or charge.probe_account:
                    account.disabled = account.probe_retry.finish(
                        now, confirmed=disabled, success=success, rate_limited=bool(delay))
                if exhausted or charge.probe_group:
                    group.exhausted = group.probe_retry.finish(
                        now, confirmed=exhausted, success=success, rate_limited=bool(delay))
                if delay:
                    group.resume = max(group.resume, now + delay)
                group.finish(charge, actual)
                self.usage[account.name]['tokens'] += actual or 0
                self.manager.changed.notify_all()


def _retry_after(headers):
    for name, divisor in (('retry-after-ms', 1000), ('Retry-After', 1)):
        try:
            delay = float(headers.get(name)) / divisor
            if math.isfinite(delay) and delay >= 0:
                return max(.1, delay)
        except (TypeError, ValueError, OverflowError):
            pass
    try:
        return max(.1, parsedate_to_datetime(headers.get('Retry-After')).timestamp() - time.time())
    except (ValueError, TypeError, OverflowError, AttributeError, OSError):
        return 2
