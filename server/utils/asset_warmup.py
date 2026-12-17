"""Prepare the desktop launcher's default engine without submitting a document."""

import subprocess
import threading

from utils.engine_standby import EngineStandby
from utils.execute import _check_cancelled, clean_job_environment
from utils.logging_setup import get_logger, redact_secrets
from utils.task_manager import task_manager

logger = get_logger('asset_warmup')


class AssetWarmup:
    """One background download per process. Next itself retries after a failure."""

    def __init__(self, manager):
        self.manager = manager
        self.state = 'preparing'
        self._done = threading.Event()
        self._lock = threading.Lock()
        self._started = False
        self._closed = False
        self._process = None
        self.standby = EngineStandby()
        self.manager.next_standby = self.standby

    def start(self):
        with self._lock:
            if self._closed or self._started:
                return
            self._started = True
            threading.Thread(target=self._prepare, name='prepare-next', daemon=True).start()

    def _prepare(self):
        try:
            print('正在准备翻译引擎和依赖。首次下载需要一些时间，请保持窗口开启。', flush=True)
            python, env = self.manager.get_python_and_env('pdf2zh_next')
            clean = clean_job_environment(env, None, pooled=True)
            clean.pop('NO_PROXY', None)
            with self._lock:
                if self._closed:
                    return
                print('正在检查字体和版面模型，已下载的文件会自动复用。', flush=True)
                # Run the same asset check as the Next CLI, in its own interpreter.
                self._process = subprocess.Popen([
                    str(python), '-I', '-u', '-X', 'utf8', '-c',
                    'from babeldoc.assets.assets import warmup; warmup()',
                ], env={**clean, **{k: v for k, v in env.items() if k.upper() in (
                    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR')}})
            try:
                result = self._process.wait(timeout=1200)
            except subprocess.TimeoutExpired:
                self._process.kill()
                self._process.wait()
                raise RuntimeError('下载超时') from None
            if result:
                raise RuntimeError(f'资源下载未完成，退出码 {result}')
            if not self._closed:
                self.state = 'ready'
                self.standby.start(python, clean)
                print('\n✅ 翻译环境已就绪。请在 Zotero 里右键原文 PDF 开始翻译，保持此窗口开启。\n', flush=True)
        except Exception as exc:
            self.state = 'retry-on-demand'
            if not self._closed:
                logger.warning('首次准备未完成。请检查网络，翻译时会自动重试。%s', redact_secrets(str(exc)))
        finally:
            self._done.set()

    def wait_for_startup(self, task_id):
        if not self._done.is_set():
            task_manager.report_stage('正在准备翻译环境、字体和版面模型，完成后会自动继续。', task_id=task_id)
        while not self._done.wait(0.25):
            _check_cancelled(task_id)
        _check_cancelled(task_id)

    def close(self):
        self.standby.close()
        with self._lock:
            if self._closed:
                return
            self._closed = True
            if not self._started:
                self._done.set()
            if self._process is not None and self._process.poll() is None:
                self._process.terminate()
