"""Local, single-user scheduler for authorized Chat Completions accounts."""

import http.client
import json
import math
import os
import re
import secrets
import threading
import time
from collections import Counter, deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

POOL_PREFIX = '/internal/pool'


@dataclass
class Charge:
    started: float
    tokens: int


class QuotaWindow:
    """One rolling minute per billing group. Caller holds AccountPools.changed."""

    def __init__(self, concurrency, rpm=0, tpm=0):
        self.concurrency, self.rpm, self.tpm = concurrency, rpm, tpm
        self.active = 0
        self.history = deque()
        self.tokens = 0
        self.resume = 0
        self.exhausted = False

    def available(self, now, tokens):
        while self.history and self.history[0].started <= now - 60:
            self.tokens -= self.history.popleft().tokens
        return not (
            self.active >= self.concurrency
            or self.exhausted
            or now < self.resume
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
    disabled: bool = False
    last_used: int = 0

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
            url = urlsplit(account['baseUrl'])
            if (
                not key
                or not key.isascii()
                or not key.isprintable()
                or not url.hostname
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

    def catalog(self):
        return [
            {'id': name, 'model': pool['model'], 'memberCount': len(members),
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
            available = [a for a in plan.members if not a.disabled and not a.group.exhausted]
            if not available:
                raise ValueError('账号池暂无可用账号，请检查鉴权和配额。')
            primary = min(
                available,
                key=lambda a: (a.group.resume > time.monotonic(), self.bound[a.name], a.active, a.last_used),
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

    def _acquire(self, batch, tokens, *, excluded=(), previous=None):
        manager = self.manager
        members = self.plan.members if batch and self.plan.split else (self.primary,)
        ticket = object()
        with manager.changed:
            choices = tuple(a for a in members if a.name not in excluded)
            entry = (self, ticket, choices, tokens)
            manager.waiters.append(entry)
            try:
                while not self.cancelled:
                    healthy = [a for a in choices if not a.disabled]
                    if previous is not None and not any(
                        not a.group.exhausted and a.group.resume <= time.monotonic()
                        and (not a.group.tpm or tokens <= a.group.tpm) for a in healthy
                    ):
                        raise previous
                    if not healthy:
                        raise Denied(401, 'account_disabled')
                    healthy = [a for a in healthy if not a.group.exhausted]
                    if not healthy:
                        raise Denied(429, 'insufficient_quota')
                    healthy = [a for a in healthy if not a.group.tpm or tokens <= a.group.tpm]
                    if not healthy:
                        raise Denied(400, 'request_exceeds_tpm')
                    # Rotate jobs after each grant. A blocked group never holds up another.
                    now = time.monotonic()
                    remaining = min(a.group.resume for a in healthy) - now
                    if remaining > 60:
                        raise Denied(429, 'rate_limit_exceeded', math.ceil(remaining))
                    for index in range(len(members)):
                        pos = (self.batch_cursor + index) % len(members)
                        account = members[pos]
                        if account not in healthy or account.active >= account.concurrency:
                            continue
                        group = account.group
                        if not group.available(now, tokens):
                            continue
                        eligible = (
                            (j, t)
                            for j, t, candidates, size in manager.waiters
                            if not j.cancelled
                            and group.available(now, size)
                            and any(
                                a.group is group and not a.disabled and a.active < a.concurrency
                                for a in candidates
                            )
                        )
                        # Serve the least recently granted PDF in this quota group.
                        # Ties preserve request order, including multiple batches of one PDF.
                        _, winner = min(eligible, key=lambda pair: pair[0].last_grant.get(group, 0))
                        if winner is not ticket:
                            continue
                        charge = account.group.reserve(now, tokens)
                        if charge is None:
                            continue
                        if batch and self.plan.split:
                            self.batch_cursor = (pos + 1) % len(members)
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
                    manager.changed.wait(0.2)
                raise Denied(409, 'job_cancelled')
            finally:
                manager.waiters.remove(entry)
                manager.changed.notify_all()

    def forward(self, data, batch):
        if (
            not isinstance(data, dict)
            or data.get('model') != self.plan.model
            or data.get('stream')
            or not isinstance(data.get('messages'), list)
            or not data['messages']
        ):
            raise Denied(400, 'invalid_model_request')
        if self.plan.output_tokens:
            data['max_tokens'] = self.plan.output_tokens
        body = json.dumps(data, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
        # UTF-8 bytes conservatively reserve input tokens without a model-specific tokenizer.
        tokens = len(body) + self.plan.output_tokens
        excluded, previous = set(), None
        while True:
            account, charge = self._acquire(batch, tokens, excluded=excluded, previous=previous)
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
        actual, disabled, exhausted, delay = None, False, False, 0
        try:
            status, headers, content = account.send(body)
            try:
                answer = json.loads(content)
            except (ValueError, UnicodeError):
                answer = None
            if status == 200 and isinstance(answer, dict) and answer.get('choices'):
                usage = answer.get('usage')
                total = usage.get('total_tokens') if isinstance(usage, dict) else None
                if type(total) is int and total > 0:
                    actual = total
                return content
            error = answer.get('error') if isinstance(answer, dict) else None
            error = error if isinstance(error, dict) else {}
            detail = ' '.join(str(error.get(k, '')) for k in ('code', 'type', 'message')).lower()
            exhausted = status == 402 or any(
                marker in detail
                for marker in (
                    'insufficient_quota',
                    'insufficient_balance',
                    'billing_hard_limit_reached',
                    'account_overdue',
                    'accessdenied.arrearage',
                    'insufficient balance',
                    'credit balance is too low',
                    '余额不足',
                    '账号已欠费',
                )
            )
            disabled = status in (401, 403)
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
                account.disabled |= disabled
                group = account.group
                group.exhausted |= exhausted
                if delay:
                    group.resume = max(group.resume, time.monotonic() + delay)
                group.finish(charge, actual)
                self.usage[account.name]['tokens'] += actual or 0
                self.manager.changed.notify_all()


def _retry_after(headers):
    value = headers.get('Retry-After')
    try:
        delay = float(headers['retry-after-ms']) / 1000 if headers.get('retry-after-ms') else float(value)
    except (TypeError, ValueError):
        try:
            delay = parsedate_to_datetime(value).timestamp() - time.time()
        except (ValueError, TypeError, OverflowError, AttributeError):
            delay = 2
    return max(0.1, delay) if math.isfinite(delay) else 2
