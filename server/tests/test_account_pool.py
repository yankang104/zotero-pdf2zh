"""Real loopback requests exercise the same scheduler used by independent PDF processes."""

import json
import socket
import time
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest
from werkzeug.serving import make_server
from utils.account_pool import AccountPools, QuotaWindow


def test_release_launcher_only_activates_local_explicit_config(tmp_path):
    import server
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.six-pools.json.example'
    (tmp_path / sample.name).write_bytes(sample.read_bytes())
    assert not server.pool_configured(tmp_path, '127.0.0.1')
    assert AccountPools.load(tmp_path, key_resolver=lambda _: pytest.fail('unexpected prompt')) is None
    (tmp_path / 'account_pools.json').write_bytes(sample.read_bytes())
    assert not server.pool_configured(tmp_path, '0.0.0.0')
    assert server.pool_configured(tmp_path, '127.0.0.1')
    pools = AccountPools.load(tmp_path, port=8891, key_resolver=lambda name: 'offline-' + name)
    assert len(pools.pools) == len(pools.accounts) == 6
    assert pools.origin == 'http://127.0.0.1:8891'


def test_release_keys_are_removed_before_children_and_only_prompt_in_terminal(monkeypatch):
    import server
    env = {'ZOTERO_POOL_KEY_A': 'offline-A', 'OTHER': 'keep'}
    resolve = server.take_pool_keys(env)
    assert env == {'OTHER': 'keep'}
    monkeypatch.setattr(server.sys, 'stdin', SimpleNamespace(isatty=lambda: False))
    assert resolve('ZOTERO_POOL_KEY_A') == 'offline-A'
    assert not resolve('ZOTERO_POOL_KEY_B')
    monkeypatch.setattr(server.sys, 'stdin', SimpleNamespace(isatty=lambda: True))
    import getpass
    monkeypatch.setattr(getpass, 'getpass', lambda prompt: 'offline-B' if 'ZOTERO_POOL_KEY_B' in prompt else '')
    assert resolve('ZOTERO_POOL_KEY_B') == 'offline-B'
    assert env == {'OTHER': 'keep'}


def test_example_defaults_to_shared_limits_and_denies_split(tmp_path, monkeypatch):
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
    (tmp_path / 'account_pools.json').write_bytes(sample.read_bytes())
    for account in ('A', 'B'):
        monkeypatch.setenv('ZOTERO_POOL_KEY_' + account, 'offline-' + account)
    manager = AccountPools.load(tmp_path)
    plan = manager.select({**selection(), 'libraryId': 1})
    assert plan.members[0].group is plan.members[1].group
    assert plan.output_tokens == 4096
    with pytest.raises(ValueError):
        manager.select({**selection(True), 'libraryId': 1})
    monkeypatch.delenv('ZOTERO_POOL_KEY_A')
    with pytest.raises(ValueError):
        AccountPools.load(tmp_path)


def test_multi_pool_example_shares_one_quota_and_selects_only_requested_pools(tmp_path, monkeypatch):
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.multi.json.example'
    (tmp_path / 'account_pools.json').write_bytes(sample.read_bytes())
    for name in 'ABCDEF':
        monkeypatch.setenv('ZOTERO_POOL_KEY_' + name, 'offline-' + name)
    manager = AccountPools.load(tmp_path)
    request = {'ids': ['pool3', 'pool1'], 'libraryId': 1, 'splitBatches': True}
    plan = manager.select(request)
    assert [a.name for a in plan.members] == list('EFAB')
    assert len({a.group for a in plan.members}) == 1
    assert all(a.concurrency == 1 and a.group.concurrency == 6 for a in plan.members)
    assert len(manager.select({**request, 'ids': list(manager.pools)}).members) == 6


def test_pool_launcher_restores_dashboard_slots_and_supports_explicit_override(service, tmp_path, monkeypatch, capsys):
    import sys
    import start_pool
    from utils.server_prefs import load_server_prefs

    folder = tmp_path / 'config'
    folder.mkdir()
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
    (folder / 'account_pools.json').write_text(
        sample.read_text(encoding='utf-8').replace('api.example.com', 'example.org').replace(
            'replace-with-authorized-model', 'mock'
        ), encoding='utf-8',
    )
    import server
    monkeypatch.setattr(server, 'config_folder', str(folder))
    monkeypatch.setattr(start_pool, '__file__', str(tmp_path / 'start_pool.py'))
    monkeypatch.setattr(start_pool, 'pool_runtime_available', lambda *_: True)
    monkeypatch.setattr(start_pool, 'is_port_available', lambda *_: True)
    for key in tuple(start_pool.os.environ):
        if key.upper().startswith('ZOTERO_POOL_KEY_'):
            monkeypatch.delenv(key)

    def check(*extra):
        monkeypatch.setattr(sys, 'argv', ['start_pool.py', '--check-only', *extra])
        start_pool.main()
        return capsys.readouterr().out

    assert 'jobs=2' in check()
    assert service.app.test_client().post('/api/config/concurrency', json={'max_concurrent_jobs': 5}).status_code == 200
    assert 'jobs=5' in check()
    assert 'jobs=8' in check('--jobs', '8')
    assert load_server_prefs(folder)['max_concurrent_jobs'] == 5
    for invalid in ('0', '9'):
        with pytest.raises(SystemExit) as error:
            check('--jobs', invalid)
        assert error.value.code == 2


def test_layout_concurrency_is_independent_of_api_and_document_slots(tmp_path, monkeypatch):
    for account in 'AB':
        monkeypatch.setenv('ZOTERO_POOL_KEY_' + account, 'offline-' + account)
    path = tmp_path / 'account_pools.json'
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
    settings = json.loads(sample.read_text(encoding='utf-8'))
    settings.pop('layoutConcurrency', None)
    path.write_text(json.dumps(settings))
    assert AccountPools.load(tmp_path).layout_concurrency == 1
    path.write_text(json.dumps({**settings, 'layoutConcurrency': 2}))
    assert AccountPools.load(tmp_path).layout_concurrency == 2
    for invalid in (True, 0, 1.5, 3):
        path.write_text(json.dumps({**settings, 'layoutConcurrency': invalid}))
        with pytest.raises(ValueError):
            AccountPools.load(tmp_path)


@pytest.fixture
def upstream():
    seen = []
    release = threading.Event()
    entered = threading.Event()

    class Model(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            prompt = body['messages'][0]['content']
            seen.append((self.headers['Authorization'], prompt, body['model'], self.path))
            if prompt == 'hold':
                entered.set()
                release.wait(5)
            code = {'auth': 401, 'slow': 429, 'quota': 429, 'balance': 429, 'bad': 400, 'forbidden': 403, 'bad-key': 403, 'payment': 402}.get(prompt, 200)
            if prompt == 'limited-A' and self.headers['Authorization'] == 'Bearer offline-A':
                code = 429
            if prompt == 'unavailable':
                code = 503
            if prompt == 'disconnect':
                return
            if prompt == 'timeout':
                release.wait(2)
                return
            self.send_response(code)
            if code == 429:
                self.send_header('Retry-After', '120' if prompt in ('slow', 'limited-A') else '3')
            self.end_headers()
            if prompt in ('non-json', 'oversized'):
                self.wfile.write(b'x' * (16 * 1024**2 + 1) if prompt == 'oversized' else b'not-json')
                return
            if prompt == 'limit':
                prompt = str(body.get('max_tokens'))
            data = {'choices': [{'message': {'content': prompt}}], 'usage': {'total_tokens': 19}}
            if code != 200:
                data = {
                    'error': {
                        'code': 'insufficient_quota' if prompt == 'quota' else 'x',
                        'message': 'secret-upstream-body',
                    }
                }
                if prompt == 'bad-key':
                    data['error']['type'] = 'invalid_api_key'
                if prompt == 'balance':
                    data['error']['message'] = 'Insufficient balance: secret-upstream-body'
            self.wfile.write(json.dumps(data).encode())

    with ThreadingHTTPServer(('127.0.0.1', 0), Model) as http:
        threading.Thread(target=http.serve_forever, kwargs={'poll_interval': 0.02}, daemon=True).start()
        try:
            yield f'http://127.0.0.1:{http.server_port}/v1', seen, entered, release
        finally:
            release.set()
            http.shutdown()


@pytest.fixture
def service(tmp_path, monkeypatch):
    import server
    from utils import execute
    from utils.task_manager import TaskManager

    manager = TaskManager()
    monkeypatch.setattr(server, 'task_manager', manager)
    monkeypatch.setattr(execute, 'task_manager', manager)
    monkeypatch.setattr(server, 'output_folder', str(tmp_path))
    monkeypatch.setattr(server, 'config_folder', str(tmp_path))
    args = SimpleNamespace(enable_venv=False, enable_winexe=False, max_concurrent_jobs=2,
                           wenyi_data_dir=tmp_path / 'wenyi', host='127.0.0.1')
    app = server.PDFTranslator(args)
    with make_server(args.host, 0, app.app, threaded=True, request_handler=server._QuietAccessHandler) as http:
        args.port = http.server_port
        thread = threading.Thread(target=http.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        try:
            yield app
        finally:
            http.shutdown()
            thread.join()


@pytest.fixture
def pools(upstream, monkeypatch, service):
    for name in 'AB':
        monkeypatch.setenv('ZOTERO_POOL_KEY_' + name, 'offline-' + name)

    def create(shared=True, layout=1, **limits):
        url = upstream[0]
        service.account_pools = AccountPools(
            {
                'layoutConcurrency': layout,
                'quotaGroups': {name: {'concurrency': 1, **limits} for name in ('g', 'other')},
                'accounts': {
                    name: {
                        'apiKeyEnv': 'ZOTERO_POOL_KEY_' + name,
                        'baseUrl': url,
                        'quotaGroupId': 'g' if shared or name == 'A' else 'other',
                    }
                    for name in 'AB'
                },
                'pools': {
                    'lab': {
                        'libraryIds': [7],
                        'accounts': ['A', 'B'],
                        'model': 'same',
                        'allowBatchSplit': True,
                    }
                },
            },
            port=service._args.port,
        )
        return service.account_pools

    return create


def selection(split=False):
    return {'id': 'lab', 'libraryId': 7, 'splitBatches': split}


def multi(*ids):
    return {'ids': list(ids), 'libraryId': 7, 'splitBatches': True}


@pytest.fixture
def combined(service, upstream, monkeypatch):
    for name in 'ABCD':
        monkeypatch.setenv('ZOTERO_POOL_KEY_' + name, 'offline-' + name)
    base = dict(model='same', libraryIds=[7], allowBatchSplit=True, maxOutputTokens=4096)
    service.account_pools = AccountPools({
        'quotaGroups': {name: {'concurrency': 1} for name in ('g', 'other', 'unused')},
        'accounts': {
            name: dict(apiKeyEnv='ZOTERO_POOL_KEY_' + name, baseUrl=upstream[0], quotaGroupId=group)
            for name, group in zip('ABCD', ('g', 'g', 'other', 'unused'))
        },
        'pools': {
            'one': dict(base, accounts=['A', 'B']),
            'two': dict(base, accounts=['B', 'C'], maxOutputTokens=2048),
            'three': dict(base, accounts=['D']),
            'private': dict(base, accounts=['D'], libraryIds=[8]),
            'fixed': dict(base, accounts=['C'], allowBatchSplit=False),
            'different': dict(base, accounts=['D'], model='other'),
        },
    }, port=service._args.port)
    return service.account_pools


def test_multi_catalog_only_lists_public_descriptions_for_local_plugin(combined, service, monkeypatch, upstream):
    import server
    monkeypatch.setattr(server, 'pool_runtime_available', lambda *_: True)
    client = service.app.test_client()
    assert 'multiAccountPool' not in client.get('/health').json
    path = '/api/account-pools'
    assert client.get(path, headers={'Origin': 'https://example.org'}).status_code == 403
    assert client.get(path, environ_base={'REMOTE_ADDR': '192.0.2.1'}).status_code == 403
    assert client.get(path).status_code == 403
    headers = {'Authorization': 'Bearer ' + combined.client_token}
    assert client.get(path, headers={**headers, 'Origin': 'null'}).status_code == 403
    reply = client.get(path, headers={**headers, 'Origin': 'chrome://zotero'})
    assert reply.status_code == 200
    assert reply.json['multiAccountPool'] and reply.json['accountPool']
    assert reply.json['pools'][0] == {'libraryIds': [7], 'id': 'one', 'model': 'same', 'allowBatchSplit': True, 'memberCount': 2}
    assert all(set(p) == {'id', 'model', 'allowBatchSplit', 'memberCount', 'libraryIds'} for p in reply.json['pools'])
    assert 'offline-' not in reply.text and upstream[0] not in reply.text


def test_multi_validation_is_atomic_and_never_broadens_library_access(combined, service, upstream):
    import base64
    client = service.app.test_client()
    client.environ_base['HTTP_AUTHORIZATION'] = 'Bearer ' + combined.client_token
    for name, reason in [('private', '资料库'), ('fixed', '分流'), ('different', '模型'), ('unknown', '账号池')]:
        with pytest.raises(ValueError, match=reason):
            combined.select(multi('one', name))
        data = dict(accountPool=multi('one', name), engine='pdf2zh_next', fileName='paper.pdf',
                    fileContent=base64.b64encode(b'pdf').decode())
        assert client.post('/translate', json=data).status_code == 400
    for invalid in [multi(), multi('one', 'one'), multi('one', 5), multi('one', ['two']),
                    multi('one', 'two') | {'splitBatches': False}, multi('one', 'two') | {'id': 'three'},
                    multi('one', 'two') | {'ids': 'one,two'}, multi('one', 'two') | {'libraryId': True}]:
        with pytest.raises(ValueError):
            combined.select(invalid)
    assert not upstream[1] and not combined.jobs


def test_multi_deduplicates_members_preserves_quota_and_counts_each_account_once(combined, upstream):
    plan = combined.select(multi('one', 'two'))
    assert plan.name == 'one+two' and plan.output_tokens == 2048
    assert [a.name for a in plan.members] == ['A', 'B', 'C']
    assert plan.members[1] is combined.accounts['B']
    assert plan.members[0].group is plan.members[1].group
    with combined.job(plan, 'paper') as lease, ThreadPoolExecutor(1) as workers:
        pending = workers.submit(post, lease, 'hold', True)
        try:
            assert upstream[2].wait(2)
            assert post(lease, 'overlap', True)[0] == 200
            assert [r[0] for r in upstream[1]] == ['Bearer offline-A', 'Bearer offline-C']
            assert lease.snapshot()['peakConcurrency'] == 2
        finally:
            upstream[3].set()
        assert pending.result(2)[0] == 200
        assert post(lease, 'terms')[0] == 200
        assert post(lease, 'body', True)[0] == 200
        assert post(lease, 'body2', True)[0] == 200
        usage = lease.snapshot()
        assert usage['pools'] == [
            {'id': 'one', 'accounts': ['A', 'B'], 'sharedAccounts': []},
            {'id': 'two', 'accounts': ['C'], 'sharedAccounts': ['B']},
        ]
        assert usage['bodyBatches'] == {'A': 2, 'B': 1, 'C': 1}
        assert usage['accounts']['A'] == {'requests': 3, 'tokens': 57}
        assert 'offline-' not in str(usage) and lease.token not in str(usage)
    reverse = combined.select(multi('two', 'one'))
    with combined.job(reverse, 'reversed') as lease:
        assert lease.snapshot()['pools'][0]['accounts'] == ['B', 'C']
        assert lease.snapshot()['pools'][1]['accounts'] == ['A']


def test_multi_reassigns_rejected_body_but_keeps_terms_on_primary(combined, upstream):
    with combined.job(combined.select(multi('one', 'two')), 'paper') as lease:
        status, reply = post(lease, 'limited-A', True)
        assert status == 200 and json.loads(reply)['choices'][0]['message']['content'] == 'limited-A'
        assert post(lease, 'next', True)[0] == 200
        assert post(lease, 'primary-only')[0] == 429
        assert [(r[0][-1],r[1]) for r in upstream[1]] == [('A','limited-A'),('C','limited-A'),('C','next')]
        assert lease.snapshot()['bodyBatches'] == {'A': 1, 'C': 2}
        assert lease.snapshot()['reassignments'] == 1
        assert all(a.active == 0 and a.group.active == 0 for a in combined.accounts.values())


@pytest.mark.parametrize('failure, expected, status', [('auth','ABC',401), ('slow','AC',429), ('quota','AC',429), ('bad','A',400)])
def test_multi_failures_are_bounded_by_unique_eligible_accounts(combined, upstream, failure, expected, status):
    with combined.job(combined.select(multi('one', 'two')), 'paper') as lease:
        code, reply = post(lease, failure, True)
        assert code == status and b'secret-upstream-body' not in reply
        assert ''.join(r[0][-1] for r in upstream[1]) == expected
        assert lease.snapshot()['reassignments'] == len(expected)-1
        assert not combined.accounts['D'].disabled and not combined.accounts['D'].group.exhausted


@contextmanager
def job(manager, name, split=False):
    plan = manager.select(selection(split))
    with manager.job(plan, name) as lease:
        yield lease


def post(lease, text, batch=False, key=None):
    url = urlsplit(lease.base_url)
    client = HTTPConnection(url.hostname, url.port, timeout=6)
    try:
        client.request(
            'POST',
            url.path + '/chat/completions',
            json.dumps(
                {
                    'model': 'same',
                    'messages': [{'role': 'user', 'content': text}],
                }
            ),
            {'Authorization': 'Bearer ' + (key or lease.token), 'X-PDF2zh-Batch': '1' if batch else '0'},
        )
        response = client.getresponse()
        return response.status, response.read()
    finally:
        client.close()


def test_eight_jobs_share_the_main_listener_and_revoke_their_routes(pools, service, upstream, monkeypatch):
    from contextlib import ExitStack

    manager = pools(shared=False)
    bound = []
    original_bind = socket.socket.bind

    def record_bind(sock, address):
        bound.append(address)
        return original_bind(sock, address)

    monkeypatch.setattr(socket.socket, 'bind', record_bind)
    with ExitStack() as stack:
        leases = [stack.enter_context(job(manager, f'paper-{n}')) for n in range(8)]
        assert bound == []
        assert {urlsplit(lease.base_url).port for lease in leases} == {service._args.port}
        assert len({lease.base_url for lease in leases}) == 8
        assert len({lease.token for lease in leases}) == 8
        with ThreadPoolExecutor(8) as threads:
            replies = list(threads.map(lambda lease: post(lease, lease.task_id), leases))
        for i, (status, body) in enumerate(replies):
            assert status == 200
            assert json.loads(body)['choices'][0]['message']['content'] == f'paper-{i}'
            assert post(leases[i], 'crossed', key=leases[i - 1].token)[0] == 401
        assert bound == []
    assert post(leases[0], 'expired')[0] == 401
    assert len(upstream[1]) == 8


def test_only_local_authenticated_requests_can_use_the_pool_route(pools, service, upstream):
    client = service.app.test_client()
    with job(pools(), 'one') as lease:
        path = urlsplit(lease.base_url).path + '/chat/completions'
        headers = {'Authorization': 'Bearer ' + lease.token}
        data = {'model': 'same', 'messages': [{'role': 'user', 'content': 'private'}]}
        assert client.post(path, json=data).status_code == 401
        assert client.post(path, json=data, headers=headers, environ_base={'REMOTE_ADDR': '192.0.2.1'}).status_code == 401
        assert client.post(path, json=data, headers={**headers, 'Origin': 'https://example.org'}).status_code == 401
        assert client.post(path, data=b'bad json', headers=headers).status_code == 400
        assert client.post(path, data=b'x' * (8 * 1024**2 + 1), headers=headers).status_code == 413
        assert not upstream[1]


def test_shared_limit_blocks_second_pdf_and_cancellation_does_not_free_the_first(pools, upstream):
    _, seen, entered, release = upstream
    manager = pools()
    with job(manager, 'first') as first, job(manager, 'second') as second, ThreadPoolExecutor(2) as threads:
        sending = threads.submit(post, first, 'hold')
        try:
            assert entered.wait(2)
            waiting = threads.submit(post, second, 'cancel')
            with pytest.raises(TimeoutError):
                waiting.result(0.15)
            second.cancel()
            assert waiting.result(2)[0] == 409
            assert not manager.waiters and not second.usage
            assert [x[1] for x in seen] == ['hold']
        finally:
            release.set()
        assert sending.result(2)[0] == 200
        assert post(first, 'continue')[0] == 200
        assert first.usage == {'A': {'requests': 2, 'tokens': 38}}


def test_shared_group_gives_every_waiting_pdf_a_turn_before_repeating(pools, upstream):
    import time

    _, seen, entered, release = upstream
    manager = pools()
    with (job(manager, 'a') as a, job(manager, 'b') as b, job(manager, 'c') as c,
          ThreadPoolExecutor(6) as threads):
        replies = [threads.submit(post, a, 'hold')]
        try:
            assert entered.wait(2)
            for n, (lease, prompt) in enumerate([(a, 'a2'), (a, 'a3'), (b, 'b1'), (b, 'b2'), (c, 'c1')], 1):
                replies.append(threads.submit(post, lease, prompt))
                end = time.monotonic() + 2
                while len(manager.waiters) != n:
                    assert time.monotonic() < end
                    time.sleep(0.005)
        finally:
            release.set()
        assert all(f.result(3)[0] == 200 for f in replies)
        assert [r[1] for r in seen] == ['hold', 'b1', 'c1', 'a2', 'b2', 'a3']


@pytest.mark.parametrize('header', ['X-PDF2zh-Read-Timeout', 'X-Stainless-Read-Timeout'])
def test_queue_timeout_removes_waiter_without_late_send(pools, upstream, service, header):
    _, seen, entered, release = upstream
    manager = pools(rpm=10)
    with job(manager, 'a') as a, job(manager, 'b') as b, ThreadPoolExecutor(2) as threads:
        sending = threads.submit(post, a, 'hold')
        try:
            assert entered.wait(2)
            waiting = threads.submit(
                service.app.test_client().post, urlsplit(b.base_url).path + '/chat/completions',
                headers={'Authorization': 'Bearer ' + b.token, header: '0.4'},
                json={'model': 'same', 'messages': [{'role': 'user', 'content': 'expired'}]},
            )
            reply = waiting.result(2)
            assert reply.status_code == 503 and reply.json['error']['code'] == 'queue_timeout'
            assert reply.headers['Retry-After'] == '2' and reply.headers['x-should-retry'] == 'false'
            assert not manager.waiters and not b.usage and len(b.primary.group.history) == 1
        finally:
            release.set()
        assert sending.result(2)[0] == 200
        assert post(b, 'next')[0] == 200
        assert [r[1] for r in seen] == ['hold', 'next']


def test_reassignment_shares_default_queue_deadline(combined, upstream, monkeypatch):
    from utils import account_pool
    clock = SimpleNamespace(monotonic=lambda: 1.0)
    monkeypatch.setattr(account_pool, 'time', clock)
    with combined.job(combined.select(multi('one', 'two')), 'paper') as lease:
        send = lease.primary.send

        def refused(body):
            clock.monotonic = lambda: 61.0
            return send(body)

        monkeypatch.setattr(lease.primary, 'send', refused)
        status, body = post(lease, 'limited-A', True)
        assert status == 503 and b'queue_timeout' in body
        assert len(upstream[1]) == 1 and not combined.waiters and not lease.reassignments


@pytest.mark.parametrize('reason', ['rpm', 'rate-limit', 'probe', 'alternate-account', 'alternate-group'])
def test_queue_wakes_as_soon_as_capacity_returns_before_deadline(pools, upstream, monkeypatch, reason):
    from utils import account_pool
    now = 100.0
    manager = pools(shared=False, rpm=1)
    monkeypatch.setattr(account_pool, 'time', SimpleNamespace(monotonic=lambda: now))

    def advance(timeout):
        nonlocal now
        assert 0 < timeout <= 0.15 + 1e-9
        now += timeout

    monkeypatch.setattr(manager.changed, 'wait', advance)
    with job(manager, 'paper', split=True) as lease:
        group = lease.primary.group
        if reason == 'rpm':
            group.finish(group.reserve(now - 59.9, 10), 10)
        elif reason == 'rate-limit':
            group.resume = now + .1
        elif reason.startswith('alternate'):
            group.resume = now + 1
            alternate = manager.accounts['B']
            if reason == 'alternate-account':
                alternate.disabled = now + .1
            else:
                alternate.group.exhausted = now + .1
        else:
            lease.primary.disabled = now
            lease.primary.probe_retry.until = now + .1
        lease.forward({'model': 'same', 'messages': [{'role': 'user', 'content': 'ok'}]},
                      reason.startswith('alternate'), deadline=now + .15)
        assert now == pytest.approx(100.1)
        assert len(upstream[1]) == 1 and not manager.waiters


@pytest.mark.parametrize('invalid', ['-1', '0', 'NaN', 'inf', 'invalid', '1000000'])
def test_queue_headers_cannot_extend_budget(monkeypatch, invalid):
    from utils import account_pool
    monkeypatch.setattr(account_pool, 'time', SimpleNamespace(monotonic=lambda: 20.0))
    headers = {'X-PDF2zh-Read-Timeout': invalid}
    assert account_pool.queue_deadline(headers) == 80
    headers['X-Stainless-Read-Timeout'] = '8'
    assert account_pool.queue_deadline(headers) == pytest.approx(27.2)


def test_document_binding_is_stable_and_parallel_across_independent_groups(pools, upstream):
    _, seen, entered, release = upstream
    manager = pools(shared=False)
    with job(manager, 'first') as first, job(manager, 'second') as second, ThreadPoolExecutor(1) as threads:
        pending = threads.submit(post, first, 'hold')
        try:
            assert entered.wait(2)
            assert post(second, 'wrong', key=first.token)[0] == 401
            assert post(second, 'later', batch=True)[0] == 200
            assert not pending.done()
        finally:
            release.set()
        assert pending.result()[0] == 200
        assert post(first, 'last', batch=True)[0] == 200
    assert seen == [
        ('Bearer offline-' + account, text, 'same', '/v1/chat/completions')
        for account, text in [('A', 'hold'), ('B', 'later'), ('A', 'last')]
    ]


def test_one_paper_shows_per_account_activity_and_peak_without_other_jobs(pools, service, upstream):
    import server

    _, _, entered, release = upstream
    manager = pools(shared=False)
    client = service.app.test_client()
    for name in ['one', 'other']:
        server.task_manager.add_task(name, {'state': 'running', 'active': True})
    with job(manager, 'one', True) as lease, job(manager, 'other'), ThreadPoolExecutor(1) as threads:
        sending = threads.submit(post, lease, 'hold', True)
        try:
            assert entered.wait(2)
            assert post(lease, 'body', batch=True)[0] == 200
            detail = client.get('/api/tasks/one').json['task']['poolUsage']
            assert detail['primary'] == 'A' and detail['splitBatches'] is True
            assert detail['inFlight'] == {'A': 1, 'B': 0}
            assert detail['bodyBatches'] == {'A': 1, 'B': 1}
            assert detail['peakConcurrency'] == 2
            assert detail['accounts']['B'] == {'requests': 1, 'tokens': 19}
            assert lease.token not in str(detail) and 'offline-' not in str(detail)
            tasks = client.get('/api/tasks').json['tasks']
            assert tasks[0]['poolUsage'] == detail
            assert tasks[1]['poolUsage']['peakConcurrency'] == 0
            events = client.get('/events', buffered=False)
            try:
                assert json.loads(next(events.response)[6:])['data'] == tasks
            finally:
                events.close()
        finally:
            release.set()
        assert sending.result(2)[0] == 200
        assert post(lease, 'terms')[0] == 200
        updated = client.get('/api/tasks/one').json['task']['poolUsage']
        assert updated['inFlight'] == {'A': 0, 'B': 0}
        assert updated['peakConcurrency'] == 2
        assert updated['bodyBatches'] == detail['bodyBatches']
        assert updated['accounts']['A']['requests'] == 2
        assert detail['accounts']['A']['requests'] == 1


def test_only_explicit_body_batches_split_and_auth_failure_stays_local(pools, upstream):
    manager = pools()
    with job(manager, 'one', True) as first:
        for text, batch in [('probe', False), ('b1', True), ('b2', True), ('terms', False)]:
            assert post(first, text, batch)[0] == 200
        assert [x[0][-1] for x in upstream[1]] == ['A', 'A', 'B', 'A']
        status, detail = post(first, 'auth')
        assert status == 401 and b'secret-upstream-body' not in detail
        assert post(first, 'blocked')[0] == 401
        with job(manager, 'two') as second:
            assert post(second, 'ok')[0] == 200
    assert [x[1] for x in upstream[1]][-2:] == ['auth', 'ok']
    assert upstream[1][-1][0] == 'Bearer offline-B'


def test_quota_exhaustion_blocks_the_group_and_never_uses_another_pool(pools, upstream):
    manager = pools()
    with job(manager, 'one') as first, job(manager, 'two') as second:
        assert post(first, 'quota')[0] == 429
        assert post(second, 'no')[0] == 429
    assert len(upstream[1]) == 1


def test_long_cooldown_returns_immediately_and_only_blocks_its_group(pools, upstream):
    manager = pools(shared=False, rpm=10)
    with job(manager, 'one', True) as first, job(manager, 'two') as second:
        assert post(first, 'slow')[0] == 429
        assert post(second, 'ok')[0] == 200
        assert post(first, 'split', batch=True)[0] == 200
        with ThreadPoolExecutor(1) as threads:
            try:
                status, detail = threads.submit(post, first, 'blocked').result(2)
                assert status == 429 and b'rate_limit_exceeded' in detail
            finally:
                first.cancel()
        assert len(first.primary.group.history) == 1
        assert [x[1] for x in upstream[1]] == ['slow', 'ok', 'split']


def test_billing_message_cannot_exhaust_shared_group_or_echo_details(pools, upstream):
    manager = pools()
    with job(manager, 'one') as first, job(manager, 'two') as second:
        status, detail = post(first, 'balance')
        assert status == 429 and b'rate_limit_exceeded' in detail and b'secret-upstream-body' not in detail
        assert not second.primary.group.exhausted


def test_config_rejects_duplicate_keys_and_ambiguous_model_names(tmp_path, monkeypatch):
    monkeypatch.setenv('ZOTERO_POOL_KEY_A', 'offline-A')
    config = {
        'quotaGroups': {'g': {'concurrency': 1}},
        'accounts': {
            'A': {'apiKeyEnv': 'ZOTERO_POOL_KEY_A', 'baseUrl': 'https://example.org/v1', 'quotaGroupId': 'g'}
        },
        'pools': {'lab': {'libraryIds': [7], 'accounts': ['A'], 'model': 'same'}},
    }
    path = tmp_path / 'account_pools.json'
    for model in ['"model": "other", "model": "same"', '"model": " same "']:
        path.write_text(json.dumps(config).replace('"model": "same"', model), encoding='utf-8')
        with pytest.raises(ValueError):
            AccountPools.load(tmp_path)


def test_cancellation_preserves_usage_without_overwriting_terminal_state(tmp_path):
    from utils.task_manager import TaskManager
    from utils.task_store import TaskStore

    manager = TaskManager()
    path = tmp_path / 'jobs.sqlite3'
    manager.use_database(path)
    manager.add_task('job', {})
    assert manager.start_task('job')
    assert manager.cancel_task('job') == 'cancelling'
    usage = {'id': 'lab', 'libraryId': 7, 'accounts': {'A': {'requests': 4, 'tokens': 23}}}
    manager.record_pool_usage('job', usage)
    assert manager.finish_cancellation('job')
    manager.record_pool_usage('job', {})
    record = TaskStore(path).get('job')
    assert record['state'] == 'cancelled' and record['poolUsage'] == usage
    assert manager.get_task_record('job')['poolUsage'] == usage


def test_quota_window_retains_sent_requests_and_reconciles_actual_tokens():
    window = QuotaWindow(concurrency=1, rpm=2, tpm=100)
    first = window.reserve(0, 80)
    assert first is not None and window.reserve(1, 1) is None
    window.finish(first, 25)
    assert window.reserve(2, 76) is None
    second = window.reserve(3, 60)
    assert second is not None
    window.finish(second, None)
    assert window.reserve(59, 1) is None
    assert window.reserve(60, 40) is not None


def test_pool_selection_rejects_unapproved_scopes_and_invalid_flags(pools):
    manager = pools()
    for override in [
        {'libraryId': 8},
        {'libraryId': True},
        {'splitBatches': 'true'},
        {'id': 'other'},
        {'baseUrl': 'http://127.0.0.1:1'},
    ]:
        with pytest.raises(ValueError):
            manager.select({**selection(), **override})


def test_translation_route_requires_local_pool_scope_and_stages_no_account_secrets(
    pools, upstream, tmp_path, monkeypatch, service
):
    import base64

    import server
    import toml
    from utils import execute
    manager = server.task_manager
    monkeypatch.setenv('PDF2ZH_TERM_OPENAI_API_KEY', 'other-term-key')
    monkeypatch.setenv('PDF2ZH_DEEPSEEK_API_KEY', 'other-api-key')
    for name in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'DASHSCOPE_API_KEY'):
        monkeypatch.setenv(name, 'must-not-inherit')
    source = tmp_path / 'config.toml'
    source.write_text(
        'term_openai = true\n[openai_detail]\nopenai_api_key="saved-secret"\n', encoding='utf-8'
    )
    monkeypatch.setitem(server.config_path, 'pdf2zh_next', str(source))
    pools(layout=2)
    client = service.app.test_client()
    data = {
        'accountPool': selection(),
        'engine': 'pdf2zh_next',
        'fileName': 'same.pdf',
        'dual': False,
        'fileContent': base64.b64encode(b'fixture').decode(),
        'next_service': 'lab',
    }
    assert client.post('/translate', json=data).status_code == 403
    client.environ_base['HTTP_AUTHORIZATION'] = 'Bearer ' + service.account_pools.client_token
    for override in [
        {'llm_api': {}},
        {'llm_failover': True},
        {'accountPool': selection() | {'libraryId': 9}},
    ]:
        assert client.post('/translate', json=data | override).status_code == 400
    assert client.post('/translate', json=data, environ_base={'REMOTE_ADDR': '192.0.2.23'}).status_code == 403
    assert client.post('/crop', json=data).status_code == 400
    assert not upstream[1]
    assert client.get('/health').json['maxConcurrentJobs'] == 2
    monkeypatch.setattr(server, 'pool_runtime_available', lambda *_: True)
    monkeypatch.setattr(execute, 'supports_account_pool', lambda *_: True)
    monkeypatch.setattr(execute, 'supports_translation_report', lambda *_: True)
    from pypdf import PdfWriter

    captured = []

    def child(cmd, env, task_id, *args):
        path = Path(cmd[cmd.index('--config-file') + 1])
        settings = toml.load(str(path))
        assert 'term_openai' not in settings and 'saved-secret' not in path.read_text(encoding='utf-8')
        assert 'offline-A' not in str(settings) and 'offline-B' not in str(settings)
        assert not any(k.startswith('ZOTERO_POOL_KEY_') for k in env)
        assert 'PDF2ZH_TERM_OPENAI_API_KEY' not in env and 'PDF2ZH_DEEPSEEK_API_KEY' not in env
        assert 'ZOTERO_PDF2ZH_JOB_DIR' not in env
        assert cmd[cmd.index('--pool-task-id') + 1] == task_id
        assert task_id in path.parent.name
        assert 'must-not-inherit' not in env.values()
        assert env['NO_PROXY'] == '127.0.0.1,localhost,::1'
        assert Path(env['ZOTERO_PDF2ZH_LAYOUT_LOCK']).parent == tmp_path / '.task-state'
        assert env['ZOTERO_PDF2ZH_LAYOUT_LOCK']
        assert env['ZOTERO_PDF2ZH_LAYOUT_SLOTS'] == '2'
        detail = settings['openaicompatible_detail']
        lease = SimpleNamespace(
            base_url=detail['openai_compatible_base_url'], token=detail['openai_compatible_api_key']
        )
        assert urlsplit(lease.base_url).netloc == f'127.0.0.1:{service._args.port}'
        assert task_id in lease.base_url and lease.token not in lease.base_url
        assert post(lease, 'real-route')[0] == 200
        report = Path(cmd[cmd.index('--translation-report') + 1])
        report.write_text(json.dumps({'outcome': 'complete', 'translated': 1, 'unresolved': 0, 'pages': []}))
        writer = PdfWriter()
        writer.add_blank_page(120, 160)
        writer.write(report.parent / 'same.no_watermark.zh-CN.mono.pdf')
        captured.append((task_id, path))

    monkeypatch.setattr(execute, '_execute_with_pipes', child)
    monkeypatch.setattr(execute, '_execute_with_pty', child)
    result = client.post('/translate', json=data, headers={'Host': 'example.org:1234'})
    assert result.status_code == 200, result.json
    assert len(captured) == 1 and not captured[0][1].exists()
    record = manager.get_task_record(captured[0][0])
    assert record['poolUsage']['accounts'] == {'A': {'requests': 1, 'tokens': 19}}
    assert any('config.toml' in w for w in record['warnings'])
    assert record['poolUsage']['peakConcurrency'] == 1
    assert record['poolUsage']['splitBatches'] is False
    assert record['poolUsage']['bodyBatches'] == {}
    assert client.get('/api/history').json['history'][0]['poolUsage'] == record['poolUsage']
    assert 'offline-' not in str(record)
    assert len(upstream[1]) == 1


def test_primary_prefers_shortest_cooldown_and_retry_waits(combined, upstream):
    plan = combined.select(multi('one', 'two'))
    a, _, c = plan.members
    a.group.resume = time.monotonic() + 300
    c.group.resume = time.monotonic() + 2
    with combined.job(plan, 'shortest') as lease:
        assert lease.primary is c
    a.group.resume = 0
    with combined.job(plan, 'retry') as lease:
        c.group.resume = time.monotonic() + 0.3
        assert post(lease, 'limited-A', True)[0] == 200
        assert time.monotonic() >= c.group.resume
        assert [r[0][-1] for r in upstream[1]] == ['A', 'C']


@pytest.mark.parametrize('failure,status', [('auth', 401), ('bad-key', 403), ('payment', 429), ('quota', 429)])
def test_circuit_recovers_with_one_probe(pools, upstream, failure, status, monkeypatch):
    from utils import account_pool
    clock = SimpleNamespace(monotonic=lambda: 1.0)
    monkeypatch.setattr(account_pool, 'time', clock)
    manager = pools()
    manager.accounts['A'].group.concurrency = manager.accounts['A'].concurrency = 3
    with job(manager, 'first') as lease, ThreadPoolExecutor(2) as threads:
        assert post(lease, failure)[0] == status
        assert post(lease, 'blocked')[0] in (401, 429)
        assert len(upstream[1]) == 1
        clock.monotonic = lambda: 10000.0
        probe = threads.submit(post, lease, 'hold')
        try:
            assert upstream[2].wait(1)
            other = threads.submit(post, lease, 'next')
            with pytest.raises(TimeoutError):
                other.result(.12)
        finally:
            upstream[3].set()
        assert probe.result()[0] == other.result()[0] == 200
        assert not lease.primary.disabled and not lease.primary.group.exhausted


def test_permission_denial_is_not_bad_credentials(pools):
    with job(pools(), 'first') as lease:
        assert post(lease, 'forbidden')[0] == 403
        assert post(lease, 'ok')[0] == 200


@pytest.mark.parametrize('first', ['auth', 'quota'])
@pytest.mark.parametrize('failure,status,delay', [
    ('balance', 429, 3), ('slow', 429, 120), ('unavailable', 503, 5),
    ('disconnect', 502, 5), ('non-json', 502, 5), ('forbidden', 403, 5),
])
def test_probe_temporary_failure_allows_early_recovery(pools, upstream, monkeypatch, first, failure, status, delay):
    from utils import account_pool
    clock = SimpleNamespace(monotonic=lambda: 1.0)
    monkeypatch.setattr(account_pool, 'time', clock)
    manager = pools()
    with job(manager, 'paper') as lease:
        account, group = lease.primary, lease.primary.group
        assert post(lease, first)[0] in (401, 429)
        clock.monotonic = lambda: 301.0
        assert post(lease, failure)[0] == status
        assert not (account.ready(301.0) and group.available(301.0, 1))
        clock.monotonic = lambda: 301.0 + delay
        assert account.ready(clock.monotonic()) and group.available(clock.monotonic(), 1)
        assert post(lease, 'recovered')[0] == 200
        assert not account.disabled and not group.exhausted and len(upstream[1]) == 3


@pytest.mark.parametrize('first', ['auth', 'quota'])
@pytest.mark.parametrize('again', ['bad-key', 'payment'])
def test_probe_only_reopens_confirmed_failure_scope(pools, monkeypatch, first, again):
    from utils import account_pool
    clock = SimpleNamespace(monotonic=lambda: 1.0)
    monkeypatch.setattr(account_pool, 'time', clock)
    with job(pools(), 'paper') as lease:
        assert post(lease, first)[0] in (401, 429)
        clock.monotonic = lambda: 301.0
        assert post(lease, again)[0] in (403, 429)
        account = lease.primary
        assert (account.disabled == 601.0) == (again == 'bad-key')
        assert (account.group.exhausted == 601.0) == (again == 'payment')


@pytest.mark.parametrize('first', ['auth', 'quota'])
def test_transient_probe_backoff_is_bounded(pools, monkeypatch, first):
    from utils import account_pool
    now = 1.0
    monkeypatch.setattr(account_pool, 'time', SimpleNamespace(monotonic=lambda: now))
    manager = pools()
    with job(manager, 'paper') as lease:
        assert post(lease, first)[0] in (401, 429)
        now += 300
        account, group = lease.primary, lease.primary.group
        for delay in (5, 10, 20, 40, 60, 60):
            assert post(lease, 'unavailable')[0] == 503
            assert not (account.ready(now + delay - .1) and group.available(now + delay - .1, 1))
            now += delay
            assert account.ready(now) and group.available(now, 1)
        assert post(lease, 'ok')[0] == 200


@pytest.mark.parametrize('failure', ['auth', 'quota'])
def test_older_in_flight_success_cannot_clear_newer_refusal(pools, upstream, failure):
    manager = pools(concurrency=2)
    with job(manager, 'paper') as lease, ThreadPoolExecutor(1) as threads:
        earlier = threads.submit(post, lease, 'hold')
        try:
            assert upstream[2].wait(2)
            assert post(lease, failure)[0] in (401, 429)
        finally:
            upstream[3].set()
        assert earlier.result(2)[0] == 200
        assert post(lease, 'blocked')[0] == (401 if failure == 'auth' else 429)
        assert len(upstream[1]) == 2


@pytest.mark.parametrize('first', ['auth', 'quota'])
def test_transient_probe_keeps_single_probe_and_allows_new_job(pools, upstream, monkeypatch, first):
    from utils import account_pool
    now = 1.0
    monkeypatch.setattr(account_pool, 'time', SimpleNamespace(monotonic=lambda: now))
    manager = pools(concurrency=3)
    with job(manager, 'paper') as lease, ThreadPoolExecutor(2) as threads:
        assert post(lease, first)[0] in (401, 429)
        now += 300
        assert post(lease, 'unavailable')[0] == 503
        with job(manager, 'second') as second:
            if first == 'auth':
                assert second.primary.name == 'B' and post(second, 'unaffected')[0] == 200
            else:
                assert second.primary.group is lease.primary.group
        now += 5
        probe = threads.submit(post, lease, 'hold')
        try:
            assert upstream[2].wait(2)
            other = threads.submit(post, lease, 'wait')
            with pytest.raises(TimeoutError):
                other.result(.12)
        finally:
            upstream[3].set()
        assert probe.result(2)[0] == other.result(2)[0] == 200
        assert not lease.primary.probe_retry.backoff and not lease.primary.group.probe_retry.backoff


@pytest.mark.parametrize('ms', ['NaN', 'invalid', 'inf', ''])
def test_invalid_retry_milliseconds_preserve_seconds(ms):
    from utils.account_pool import _retry_after
    assert _retry_after({'retry-after-ms': ms, 'Retry-After': '5'}) == 5


@pytest.mark.parametrize('suffix', ['/路径', '/a b', '/a\tb', '/a\n', '/\x7f', '/bad%zz'])
def test_load_rejects_invalid_endpoint_path(tmp_path, suffix):
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
    config = json.loads(sample.read_text(encoding='utf-8'))
    config['accounts']['A']['baseUrl'] = 'https://example.org' + suffix
    (tmp_path / 'account_pools.json').write_text(json.dumps(config))
    with pytest.raises(ValueError):
        AccountPools.load(tmp_path, key_resolver=lambda name: name)


def test_tpm_reserves_and_sends_lowest_output_limit(combined, upstream):
    plan = combined.select(multi('one', 'two'))
    for member in plan.members:
        member.group.tpm = 2300
    with combined.job(plan, 'limit') as lease:
        status, body = post(lease, 'limit', True)
        assert status == 200 and json.loads(body)['choices'][0]['message']['content'] == '2048'
        assert lease.primary.group.tokens == 19
        assert post(lease, '长' * 1000, True)[0] == 400
        assert len(upstream[1]) == 1


@pytest.mark.parametrize('failure', ['disconnect', 'timeout', 'non-json', 'oversized'])
def test_uncertain_response_never_reassigned(combined, upstream, failure, monkeypatch):
    from utils import account_pool
    if failure == 'timeout':
        client = account_pool.http.client.HTTPConnection
        monkeypatch.setattr(account_pool.http.client, 'HTTPConnection',
                            lambda host, port, **kwargs: client(host, port, timeout=.15))
    with combined.job(combined.select(multi('one', 'two')), 'test') as lease:
        status, body = post(lease, failure, True)
        assert status == 502 and json.loads(body)['error']['code']
        assert len(upstream[1]) == 1 and not lease.primary.group.active


@pytest.mark.parametrize('raw', [b'NaN', b'1e999', b'{}', b'null', b'[]'])
def test_callback_rejects_malformed_prompt_before_forwarding(pools, service, upstream, raw):
    with job(pools(), 'one') as lease:
        response = service.app.test_client().post(urlsplit(lease.base_url).path + '/chat/completions',
            headers={'Authorization': 'Bearer ' + lease.token},
            data=b'{"model":"same","messages":[{"role":"user","content":' + raw + b'}]}')
        assert response.status_code == 400 and response.json['error']['code'] == 'invalid_model_request'
        assert not upstream[1]


def test_local_client_token_rotates_and_cleans_up_only_its_own_file(pools, tmp_path):
    import stat
    one, two = pools(), pools()
    assert one.client_token != two.client_token
    with one.publish_client_token(tmp_path) as first:
        assert first.read_text() == one.client_token
        if __import__('os').name != 'nt':
            assert stat.S_IMODE(first.stat().st_mode) == 0o600
        first.write_text(two.client_token)
    assert first.read_text() == two.client_token
    with two.publish_client_token(tmp_path) as second:
        assert second == first
    assert not second.exists()


def test_private_files_are_not_downloadable(service, tmp_path):
    client = service.app.test_client()
    for name in ('.layout.lock', 'task.sqlite3', 'other.csv', 'log.txt', 'config.toml'):
        (tmp_path / name).write_text('private')
        assert client.get('/translatedFile/' + name).status_code in (400, 404)
    for name in ('paper.PDF', 'paper.glossary.csv'):
        (tmp_path / name).write_text('ok')
        with client.get('/translatedFile/' + name) as response:
            assert response.status_code == 200


def test_standalone_keeps_normal_proxy_and_removes_stale_job(monkeypatch):
    from utils import next_engine
    monkeypatch.setenv('ZOTERO_PDF2ZH_JOB_DIR', 'stale')
    monkeypatch.setenv('ZOTERO_POOL_KEY_A', 'private')
    monkeypatch.setenv('HTTPS_PROXY', 'normal-proxy')
    captured = {}
    monkeypatch.setattr(next_engine.subprocess, 'run', lambda *a, **kw: captured.update(kw['env']))
    monkeypatch.setattr(next_engine.subprocess, 'CREATE_NO_WINDOW', 0, raising=False)
    next_engine._run_standalone(['pdf2zh_next'], SimpleNamespace(winexe_path='fake.exe', winexe_attach_console=False), {}, False)
    assert captured['HTTPS_PROXY'] == 'normal-proxy'
    assert 'ZOTERO_PDF2ZH_JOB_DIR' not in captured and 'ZOTERO_POOL_KEY_A' not in captured


def test_sse_shares_a_snapshot_between_subscribers(service, monkeypatch):
    calls = []
    monkeypatch.setattr(service, '_current_tasks', lambda: calls.append(1) or [])
    with service.app.test_client() as client:
        with client.get('/events', buffered=False) as a, client.get('/events', buffered=False) as b:
            assert next(a.response) == next(b.response)
            assert len(calls) == 1


@pytest.mark.parametrize('field,value', [
    ('layoutConcurrency', 3), ('quotaGroups.shared.rpm', True), ('quotaGroups.shared.tpm', -1),
    ('accounts.A.apiKeyEnv', 'OTHER'), ('accounts.A.quotaGroupId', 'missing'),
    ('accounts.A.concurrency', 257), ('accounts.A.baseUrl', 'http://example.org/v1'),
    ('accounts.A.baseUrl', 'https://example.org/v1?query=private'), ('accounts.A.unexpected', 'private'),
    ('pools.lab.libraryIds', [False]), ('pools.lab.accounts', ['A', 'A']), ('pools.lab.accounts', ['missing']),
    ('pools.lab.allowBatchSplit', 'true'), ('pools.lab.maxOutputTokens', 0), ('pools.lab.model', ' '),
])
def test_configuration_rejects_invalid_fields_without_echoing_values(tmp_path, field, value):
    sample = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
    raw = json.loads(sample.read_text(encoding='utf-8'))
    *parents, name = field.split('.')
    obj = raw
    for part in parents:
        obj = obj[part]
    obj[name] = value
    (tmp_path / 'account_pools.json').write_text(json.dumps(raw))
    with pytest.raises(ValueError, match='account_pools.json') as caught:
        AccountPools.load(tmp_path, key_resolver=lambda name: 'private-' + name)
    assert 'private' not in str(caught.value)


@pytest.mark.parametrize('failure', [KeyError, RecursionError])
def test_callback_unexpected_failures_are_json_and_redacted(pools, service, monkeypatch, failure):
    from unittest.mock import Mock
    warning = Mock()
    monkeypatch.setattr(service.app.logger, 'warning', warning)
    with job(pools(), 'sensitive-task') as lease:
        monkeypatch.setattr(lease, 'forward', Mock(side_effect=failure('private-detail')))
        status, body = post(lease, 'private-text')
        assert status == 500 and json.loads(body)['error']['code'] == 'internal_error'
        warning.assert_called_once_with('Pool callback status=%d reason=%s', 500, 'internal_error')
        for value in ('private-detail', 'private-text', lease.token, lease.task_id):
            assert value not in str(warning.call_args) + body.decode()


@pytest.mark.parametrize('failure', [EOFError, KeyboardInterrupt, OSError, 'warning'])
def test_hidden_input_failure_never_falls_back_to_plain_text(monkeypatch, failure):
    import getpass
    import sys
    import warnings
    import server

    def hidden(prompt):
        if failure == 'warning':
            warnings.warn('cannot hide input', getpass.GetPassWarning)
            pytest.fail('continued with visible input')
        raise failure()

    monkeypatch.setattr(sys, 'stdin', SimpleNamespace(isatty=lambda: True))
    monkeypatch.setattr(getpass, 'getpass', hidden)
    assert server.take_pool_keys({})('ZOTERO_POOL_KEY_A') == ''
