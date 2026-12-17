import base64
import hashlib
import io
import json
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import server
from utils import engine_standby as standby
from utils.asset_warmup import AssetWarmup
from utils.execute import clean_job_environment


@pytest.fixture
def ready(monkeypatch):
    instance = standby.EngineStandby()
    instance.python = sys.executable
    instance.env = {'PATH': 'managed'}
    child = Mock(stdout=io.BytesIO(b'preparing\nNEXT_STANDBY_READY\n'), stderr=None)
    child.poll.return_value = None
    child.stdin.write.side_effect = lambda data: min(len(data), 12)
    instance.process = child
    monkeypatch.setattr(standby, 'enough_memory', lambda: True)
    instance._watch(child)
    assert instance.ready
    yield instance, child, [sys.executable, '-u', str(standby.NEXT_POLICY_RUNNER), 'none', '--config-file', '论文.toml']
    instance.close()


def test_private_handoff_only_once_and_only_for_matching_runtime(ready):
    instance, child, cmd = ready
    env = {'PATH': 'managed', 'JOB': 'new-value'}
    assert instance.take(cmd, {'PATH': 'other'}) is None
    assert instance.take(['other', *cmd[1:]], env) is None
    assert instance.take(cmd[:-2], env) is None
    instance._discard(child, starting=True)  # delayed timer must not retire a ready worker
    assert instance.take(cmd, env) is child
    assert instance.take(cmd, env) is None
    payload = b''.join(bytes(call.args[0][:12]) for call in child.stdin.write.call_args_list)
    assert payload.endswith(b'\n') and json.loads(payload) == [cmd[3:], env]
    child.stdin.close.assert_called_once()
    instance.close()
    child.wait.assert_not_called()


def test_disabled_if_low_memory_or_already_exited(ready, monkeypatch):
    instance, child, cmd = ready
    monkeypatch.setattr(standby, 'enough_memory', lambda: False)
    assert instance.take(cmd, instance.env) is None
    child.wait.assert_called_once()
    child.stdin.write.assert_not_called()
    instance.refill()
    assert instance.process is None


def test_failed_handoff_never_replays(ready):
    instance, child, cmd = ready
    child.stdin.write.side_effect = BrokenPipeError
    with pytest.raises(BrokenPipeError):
        instance.take(cmd, instance.env)
    child.wait.assert_called_once()
    assert instance.take(cmd, instance.env) is None


def test_closed_and_expired_standby_cannot_be_claimed(ready):
    instance, child, cmd = ready
    child.poll.return_value = 1
    assert instance.take(cmd, instance.env) is None
    child.stdin.write.assert_not_called()
    instance.close()
    instance.refill()
    assert instance.process is None


def test_standby_never_inherits_job_settings_or_api_credentials(monkeypatch):
    manager = Mock()
    env = {'PATH': 'managed', 'ZOTERO_POOL_KEY_A': 'fixture', 'OPENAI_API_KEY': 'fixture',
           'ZOTERO_PDF2ZH_LAYOUT_CACHE': 'prior', 'HTTPS_PROXY': 'proxy', 'PDF2ZH_TEST': 'prior'}
    manager.get_python_and_env.return_value = (sys.executable, env)
    warmup = AssetWarmup(manager)
    warmup.standby.start = Mock()
    launch = Mock()
    launch.return_value.wait.return_value = 0
    monkeypatch.setattr(standby.subprocess, 'Popen', launch)
    warmup._prepare()
    warmup.standby.start.assert_called_once_with(sys.executable, {'PATH': 'managed'})
    assert launch.call_args.kwargs['env'] == {'PATH': 'managed', 'HTTPS_PROXY': 'proxy'}
    assert 'ZOTERO_PDF2ZH_LAYOUT_CACHE' not in clean_job_environment(env, None)


@pytest.mark.parametrize('library,ignore,origin,remote,enabled', [
    (3, False, None, '127.0.0.1', True), (9, False, 'chrome://zotero', '::1', True),
    (None, False, None, '127.0.0.1', False), (True, False, None, '127.0.0.1', False),
    ('../2', False, None, '127.0.0.1', False), (1, True, None, '127.0.0.1', False),
    (3, False, 'https://example.org', '127.0.0.1', False), (3, False, None, '192.0.2.1', False),
])
def test_layout_scope_is_derived_from_local_pdf(tmp_path, monkeypatch, library, ignore, origin, remote, enabled):
    monkeypatch.setattr(server, 'output_folder', str(tmp_path))
    service = server.PDFTranslator(SimpleNamespace(enable_venv=False, port=0, wenyi_data_dir=tmp_path / 'wenyi'))
    data = {'engine': 'pdf2zh_next', 'fileName': 'a.pdf', 'next_service': 'bing',
            'layoutLibraryId': library, 'ignoreCache': ignore, 'fileContent': base64.b64encode(b'original').decode()}
    with service.app.test_request_context('/translate', json=data, headers={'Origin': origin} if origin else {},
                                          environ_base={'REMOTE_ADDR': remote}):
        _, config = service.process_request('job')
        try:
            expected = f'{library}-{hashlib.sha256(b"original").hexdigest()}' if enabled else None
            assert getattr(config, 'layout_cache_key', None) == expected
        finally:
            service._cleanup_job_files(config)


@pytest.mark.parametrize('configured', [False, True])
def test_ordinary_next_job_does_not_receive_pool_layout_lock(tmp_path, monkeypatch, configured):
    monkeypatch.setattr(server, 'output_folder', str(tmp_path))
    service = server.PDFTranslator(SimpleNamespace(enable_venv=False, port=0, wenyi_data_dir=tmp_path / 'wenyi'))
    if configured:
        service.account_pools = SimpleNamespace(layout_concurrency=1)
    data = {
        'engine': 'pdf2zh_next',
        'fileName': 'ordinary.pdf',
        'next_service': 'bing',
        'fileContent': base64.b64encode(b'original').decode(),
    }
    with service.app.test_request_context('/translate', json=data):
        _, config = service.process_request('ordinary')
        try:
            assert config.layout_state_dir == str(tmp_path.resolve() / '.task-state')
            assert not hasattr(config, 'layout_lock')
            assert not hasattr(config, 'layout_concurrency')
        finally:
            service._cleanup_job_files(config)
