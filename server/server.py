## Zotero PDF2zh Server
# guaguastandup
# zotero-pdf2zh
import os
from flask import Flask, request, jsonify, send_file, Response, g
from werkzeug.exceptions import ClientDisconnected, RequestEntityTooLarge
from werkzeug.serving import WSGIRequestHandler
import base64
import hashlib
import subprocess
import math
import json, toml
import shutil
import tempfile
from pathlib import Path
from functools import partial
from contextlib import nullcontext
from pypdf import PdfReader
from utils.venv import VirtualEnvManager
from utils.asset_warmup import AssetWarmup
from utils.environment_lifecycle import (
    ENGINE_ENV_NAMES,
    find_existing_environment,
    format_versions,
    pdf2zh_next_meets_minimum,
    read_versions,
)
from utils.config import CUSTOM_API_PROTOCOLS, Config, clear_saved_credential
from utils.glossary_upload import validate_glossary_csv
from utils.next_engine import TranslationQualityError, TranslationReportError, run_next
from utils.translation_outputs import OutputPlan, build_next_products, plan_outputs
from utils.config_migration import prepare_config_files
from utils.cropper import Cropper
import traceback
import argparse
import sys  # 用于退出脚本
import re   # 用于解析版本号和提取错误信息
import io
import http.client
import socket  # 用于端口检查
import time    # 用于 SSE 推送间隔
import threading
import uuid    # 用于生成任务唯一标识
from datetime import datetime  # 用于记录任务开始/结束时间
# 导入自动更新模块
from utils.auto_update import check_for_updates, fetch_and_show_notices, perform_update_optimized
from utils.update_interaction import source_update_requested, update_mode
# 导入任务管理器（用于 index.html 前端进度显示）
from utils.task_manager import TaskRequestConflict, task_manager
from utils.job_queue import JobQueue
from utils.account_pool import AccountPools, Denied, POOL_PREFIX, queue_deadline, take_pool_keys
from utils.execute import pool_runtime_available
from utils.error_catalog import classify_error_blob, error_info, record_unknown_error
from utils.doctor_service import run_server_doctor, task_diagnostic_report
from utils.port_discovery import clear_port_discovery, resolve_server_port, write_port_discovery
from utils.server_prefs import clamp_max_concurrent_jobs, load_server_prefs, save_server_prefs
from utils.execute import append_task_log, get_task_log_lines
from utils.log_tee import active_log_file, install_log_tee
from utils.logging_setup import get_logger, reset_request_id, set_request_id, setup_logging, task_log_context
from utils.execute import recent_engine_output
from utils.execute import engine_tail_for_error
from utils.execute import clear_engine_tail
# 导入带进度解析的命令执行器
from utils.execute import execute_with_progress, llm_api_protocols_for_runtime, llm_features_for_runtime
from utils.config import FAILOVER_SERVICES
from utils.failover import exhaustion_message
from utils.table_mode import TABLE_MODES
from utils.legacy_engine import run_legacy
from utils.wenyi import WenyiAdapter
from utils.wenyi_runtime import ManagedWenyiRuntime
from utils.wenyi_paths import WenyiPaths

# =====================================================# 终端进度行: 同一消息原位刷新; 旧 cmd.exe 降级为空格填充
# ============================================================
_ansi_support = None

def _terminal_ansi_ok():
    """Lazy: macOS/Linux 恒 True; Windows 尝试启用 VT 处理。"""
    global _ansi_support
    if _ansi_support is not None:
        return _ansi_support
    import platform
    if platform.system() != 'Windows':
        _ansi_support = True
    else:
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.GetStdHandle(-11)  # STD_OUTPUT_HANDLE
            mode = ctypes.c_uint32()
            if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
                kernel32.SetConsoleMode(handle, mode.value | 0x0004)
                _ansi_support = True
            else:
                _ansi_support = False
        except Exception:
            _ansi_support = False
    return _ansi_support

class _ProgressLine:
    """One-line progress that refreshes in place (or space-pads on old cmd.exe)."""

    def __init__(self):
        self._prev_len = 0
        self._prev_msg = ''
        self._active = False

    def write(self, text, message):
        if message != self._prev_msg and self._active:
            sys.stdout.write('\n')
            sys.stdout.flush()
        if _terminal_ansi_ok():
            sys.stdout.write(f"\r\033[K{text}")
        else:
            # 旧 cmd.exe: 用空格覆盖前一行可能更长的残留字符
            padding = ' ' * max(0, self._prev_len - len(text))
            sys.stdout.write(f"\r{text}{padding}")
        sys.stdout.flush()
        self._prev_len = len(text)
        self._prev_msg = message
        self._active = True

    def finish(self):
        if self._active:
            sys.stdout.write('\n')
            sys.stdout.flush()
            self._active = False


_VALUE_ERROR_RE = re.compile(r'(?m)^ValueError:\s*(?P<msg>.+)$')

__version__ = "4.2.15"
logger = get_logger("server")
update_log = "远程/Docker 优先 HTTP 挂附件；新旧插件协议兼容；进度条显示翻译百分比；加固附件文件名；补齐额外字段白名单，可从下拉添加 *_enable_json_mode（默认关闭）。请同时更新插件和 Server。"

############# config file #########
pdf2zh      = 'pdf2zh'
pdf2zh_next = 'pdf2zh_next'
venv        = 'venv'

# TODO: 强制设置标准输出和标准错误的编码为 UTF-8
# sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
# sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

# 所有系统: 获取当前脚本server.py所在的路径
root_path     = os.path.dirname(os.path.abspath(__file__))
config_folder = os.path.join(root_path, 'config')
output_folder = os.path.join(root_path, 'translated')
config_path = { # 配置文件路径
    pdf2zh:      os.path.join(config_folder, 'config.json'),
    pdf2zh_next: os.path.join(config_folder, 'config.toml'),
    venv:        os.path.join(config_folder, 'venv.json'),
}

######### venv config #########
venv_name = ENGINE_ENV_NAMES.copy()

default_env_tool = 'auto' # 自动沿用已有 uv/conda；新环境优先 uv
enable_venv = True

PORT = 8891     # 默认端口号


def local_server_version(port):
    """Identify an already-running PDF2zh by its loopback health response."""
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
    try:
        connection.request('GET', '/health')
        response = connection.getresponse()
        if response.status == 200:
            health = json.loads(response.read(16384))
            if (isinstance(health, dict) and health.get('status') == 'ok'
                    and health.get('message') == 'PDF2zh Server is running'
                    and isinstance(health.get('version'), str)):
                return health['version']
    except (OSError, http.client.HTTPException, ValueError):
        pass
    finally:
        connection.close()
    return None


class _QuietAccessHandler(WSGIRequestHandler):
    # 进度查询很勤，默认访问日志会插进 tqdm/rich 进度条中间。
    _SILENT_PREFIXES = (
        '/api/tasks',
        '/api/history',
        '/events',
        '/health',
        '/favicon',
        POOL_PREFIX,
    )

    def log_request(self, code='-', size='-'):
        path = (getattr(self, 'path', None) or '').split('?', 1)[0]
        if any(path == prefix or path.startswith(prefix + '/') for prefix in self._SILENT_PREFIXES):
            return
        super().log_request(code, size)


class InvalidPDFOperation(ValueError):
    def __init__(self, message, status_code=400):
        super().__init__(message)
        self.status_code = status_code


def _readable_pdf(path):
    """Reject incomplete output before publishing it or using it for post-processing."""
    try:
        with open(path, 'rb') as stream:
            if stream.read(5) != b'%PDF-':
                return False
            size = stream.seek(0, os.SEEK_END)
            stream.seek(max(0, size - 4096))
            if b'%%EOF' not in stream.read():
                return False
            stream.seek(0)
            reader = PdfReader(stream)
            return len(reader.pages) > 0 and all(page is not None for page in reader.pages)
    except Exception:
        # The parser raises different exception types for invalid xrefs and page trees.
        return False


class _JobFiles:
    """Isolate engine files and publish results under unique download names."""
    def __init__(self, output_root, input_name):
        self.input_name = input_name
        self.output_root = Path(output_root).resolve()
        self.output_root.mkdir(parents=True, exist_ok=True)
        self.directory = Path(tempfile.mkdtemp(prefix='.job-', dir=self.output_root))
        self.token = uuid.uuid4().hex
        self._published = {}
        self.results_published = False
        # Legacy jobs recover readable PDFs by scanning; Next opts into a
        # closed list and only admits files after checking the engine report.
        self._recovery_paths = None

    def allow_recovery(self, paths):
        self._recovery_paths = tuple(paths)

    def replace_recovery_path(self, old, new):
        if not self._recovery_paths or old not in self._recovery_paths:
            raise ValueError('Cannot rename a file not approved for recovery.')
        self._recovery_paths = tuple(new if path == old else path for path in self._recovery_paths)

    def publish(self, paths):
        published = []
        for raw in paths:
            source = Path(raw).resolve()
            if source.parent != self.directory.resolve():
                raise ValueError('任务结果文件不在本次任务目录中。')
            if source in self._published:
                published.append(self._published[source])
                continue
            # Keep the product suffix intact, including on long Unicode names.
            leaf = source.name.encode('utf-8')[-218:].decode('utf-8', errors='ignore')
            destination = self.output_root / f'job-{self.token}.{leaf}'
            # Both locations are on the same filesystem. Moving after the
            # engine exits is atomic and does not duplicate large PDFs on disk.
            os.replace(source, destination)
            self._published[source] = str(destination)
            published.append(str(destination))
        return published

    def preserve_outputs(self, save_glossary=False):
        if self._recovery_paths is not None:
            self.publish(path for path in self._recovery_paths if Path(path).is_file())
            if self._recovery_paths and save_glossary:
                self.publish(self.directory.glob("*.glossary.csv"))
            return
        # Keep generated PDFs for recovery even when later post-processing
        # fails. Never publish the uploaded source as a translated result.
        paths = [path for path in self.directory.iterdir()
                 if path.is_file() and path.name != self.input_name
                 and ((path.suffix.lower() == '.pdf' and _readable_pdf(path))
                      or (save_glossary and path.name.endswith('.glossary.csv')))]
        self.publish(paths)

    def cleanup(self):
        try:
            shutil.rmtree(self.directory)
        except FileNotFoundError:
            pass


def pool_configured(folder, host):
    return host in ('127.0.0.1', '::1', 'localhost') and (Path(folder) / 'account_pools.json').is_file()


class PDFTranslator:

    def __init__(self, args, *, pool_key_resolver=None):
        self.app = Flask(__name__)
        self._args = args
        self.warmup = None
        self.account_pools = None
        self._event_lock = threading.Lock()
        self._event_until = 0.0
        host = getattr(args, 'host', '127.0.0.1')
        if host in ('127.0.0.1', '::1', 'localhost') and getattr(args, 'port', None):
            try:
                self.account_pools = AccountPools.load(
                    config_folder, host=host, port=args.port, key_resolver=pool_key_resolver,
                )
            except ValueError as error:
                logger.warning("账号池未启用。%s", error)
        self.app.config["MAX_CONTENT_LENGTH"] = getattr(args, "max_upload_mib", 256) * 1024**2
        self._jobs = JobQueue(
            getattr(args, "max_concurrent_jobs", 1),
            getattr(args, "max_pending_jobs", 4),
        )
        if getattr(args, "port", 0):
            task_manager.use_database(
                Path(output_folder) / ".task-state" / f"{args.port}.sqlite3"
            )
        if args.enable_venv:
            self.env_manager = VirtualEnvManager(config_path[venv], venv_name, args.env_tool, args.enable_mirror, args.skip_install, args.mirror_source)
            if getattr(args, 'prepare_next', False) and not args.skip_install and not args.enable_winexe:
                self.warmup = AssetWarmup(self.env_manager)
        self.cropper = Cropper()
        python = getattr(args, 'wenyi_python', None)
        bridge_url = getattr(args, 'wenyi_bridge_url', None)
        wenyi_paths = WenyiPaths.resolve(
            getattr(args, 'wenyi_data_dir', None), getattr(args, 'wenyi_cache_dir', None),
        )
        runtime = (
            ManagedWenyiRuntime(
                self.env_manager, wenyi_paths.runtime,
                session_root=wenyi_paths.sessions, cache_root=wenyi_paths.cache,
                bridge_url=bridge_url,
            )
            if args.enable_venv and not python else None
        )
        self.wenyi = WenyiAdapter(
            wenyi_paths.tasks, output_folder,
            state_root=wenyi_paths.translations, cache_root=wenyi_paths.cache, python=python,
            bridge_url=bridge_url or 'http://127.0.0.1:8765',
            timeout=getattr(args, 'wenyi_timeout', 10800),
            runtime=runtime,
        )
        self._preference_lock = threading.Lock()
        self._setup_request_logging()
        self.setup_routes()

    def _setup_request_logging(self):
        @self.app.before_request
        def _before_request_log():
            req_id = uuid.uuid4().hex[:8]
            g._req_id_token = set_request_id(req_id)
            g._req_started_at = time.monotonic()

        @self.app.after_request
        def _after_request_log(response):
            path = request.path or ''
            if not any(
                path == prefix or path.startswith(prefix + '/')
                for prefix in _QuietAccessHandler._SILENT_PREFIXES
            ):
                elapsed_ms = (time.monotonic() - g._req_started_at) * 1000.0
                logger.info("HTTP %s %s -> %s (%.0f ms)", request.method, path, response.status_code, elapsed_ms)
            return response

        @self.app.teardown_request
        def _teardown_request_log(_exc):
            token = getattr(g, '_req_id_token', None)
            if token is not None:
                reset_request_id(token)
                g._req_id_token = None

    def setup_routes(self):
        # 新增：首页路由 - 提供 index.html 前端进度监控页面
        self.app.add_url_rule('/', 'index', self.index)

        self.app.add_url_rule('/translate', 'translate', self.translate, methods=['POST'])
        self.app.add_url_rule(
            POOL_PREFIX + '/<task_id>/v1/chat/completions', 'pool_completion',
            self.pool_completion, methods=['POST'],
        )
        self.app.add_url_rule('/crop', 'crop', self.crop, methods=['POST'])
        self.app.add_url_rule('/crop-compare', 'crop-compare', self.crop_compare, methods=['POST'])
        self.app.add_url_rule('/compare', 'compare', self.compare, methods=['POST'])
        self.app.add_url_rule(
            '/translatedFile/<path:filename>',
            'download',
            self.download_file,
            methods=['GET', 'HEAD'],
        )
        self.app.add_url_rule(
            '/translatedInfo',
            'translated_info',
            self.translated_info,
            methods=['GET'],
        )

        # 新增：健康检查端点 - 用于检查服务器状态
        self.app.add_url_rule('/health', 'health', self.health_check)
        self.app.add_url_rule('/api/account-pools', 'pool_catalog', self.pool_catalog)
        # 新增：SSE 端点 - 实时推送翻译进度给 index.html 前端
        self.app.add_url_rule('/events', 'events', self.events)
        # 新增：历史记录 API - 供 index.html 前端获取翻译历史
        self.app.add_url_rule('/api/history', 'history', self.get_history)
        self.app.add_url_rule('/api/tasks', 'tasks', self.get_tasks)
        self.app.add_url_rule('/api/tasks/<task_id>', 'task', self.get_task)
        self.app.add_url_rule('/api/task/<task_id>/log', 'task_log', self.get_task_log)
        self.app.add_url_rule('/api/doctor', 'doctor', self.get_doctor)
        self.app.add_url_rule('/api/config/concurrency', 'concurrency', self.set_concurrency, methods=['POST'])
        # Wenyi registers a separate stop event for each task.
        self.app.add_url_rule('/api/task/cancel', 'task_cancel', self.task_cancel, methods=['POST'])
        # 新增：配置信息 API - 供 index.html 前端显示当前服务配置
        self.app.add_url_rule('/api/config', 'config', self.get_config)
        # 新增：清除某个服务保存在配置文件里的 API Key（插件删除 LLM API 配置时调用）
        self.app.add_url_rule('/api/llm-api/clear', 'llm_api_clear', self.llm_api_clear, methods=['POST'])
        # 新增：favicon 路由
        self.app.add_url_rule('/favicon.svg', 'favicon', self.favicon)
        # 新增：提示音音频路由
        self.app.add_url_rule('/bo.mp3', 'notification_sound', self.notification_sound)

    def _local_pool_client(self):
        return (request.remote_addr in ('127.0.0.1', '::1')
                and request.headers.get('Origin') in (None, 'chrome://zotero')
                and self.account_pools is not None
                and self.account_pools.accepts_client(request.headers.get('Authorization', '')))

    def pool_catalog(self):
        if not self._local_pool_client():
            return jsonify(status='error'), 403
        enabled = pool_runtime_available(self._args, getattr(self, 'env_manager', None))
        return jsonify(status='ok', pools=self.account_pools.catalog(), accountPool=enabled,
                       multiAccountPool=enabled, layoutConcurrency=self.account_pools.layout_concurrency
                       ), 200, {'Cache-Control': 'no-store'}

    def pool_completion(self, task_id):
        # A callback runs on this HTTP request's thread. Taking a PDF slot here
        # would deadlock when every slot is waiting for its model response.
        try:
            deadline = queue_deadline(request.headers)
            if (not self.account_pools or request.remote_addr not in ('127.0.0.1', '::1')
                    or 'Origin' in request.headers):
                raise Denied(401, 'invalid_job')
            job = self.account_pools.authenticate(task_id, request.headers.get('Authorization', ''))
            if not 0 < (request.content_length or 0) <= 8 * 1024**2:
                raise Denied(413, 'invalid_size')
            try:
                data = json.loads(request.get_data(cache=False))
            except (ValueError, RecursionError, ClientDisconnected):
                raise Denied(400, 'invalid_model_request') from None
            content = job.forward(data, request.headers.get('X-PDF2zh-Batch') == '1', deadline=deadline)
            return Response(content, mimetype='application/json')
        except Denied as exc:
            status, reason, delay = exc.status, exc.reason, exc.delay
        except (OSError, http.client.HTTPException, ValueError):
            status, reason, delay = 502, 'provider_unavailable', None
        except Exception:
            status, reason, delay = 500, 'internal_error', None
        # No URL, task id, headers, exception text or provider response in logs.
        self.app.logger.warning('Pool callback status=%d reason=%s', status, reason)
        headers = {'Retry-After': str(math.ceil(delay))} if delay is not None else {}
        if reason in ('queue_timeout', 'job_cancelled'):
            headers['x-should-retry'] = 'false'
        return jsonify(error={'code': reason, 'message': reason}), status, headers

    ##################################################################
    # 健康检查端点 /health - 检查服务器状态
    # 返回JSON格式的服务器状态信息，包括状态码、版本号和消息
    ##################################################################
    def health_check(self):
        # Do not inspect a partially installed environment or block port discovery during setup.
        warmup = getattr(self, 'warmup', None)
        state = warmup.state if warmup else 'on-demand'
        manager = None if state == 'preparing' else getattr(self, 'env_manager', None)
        failover, rpm = llm_features_for_runtime(self._args, manager)
        return jsonify({
            'status': 'ok',
            'version': __version__,
            'edition': 'YK',
            'message': 'PDF2zh Server is running',
            'nextPreparation': state,
            'outputDir': os.path.abspath(output_folder),
            'tableModes': list(TABLE_MODES),
            'deepseekFlashThinkingPatch': True,  # Runtime validated per job.
            'engines': ['pdf2zh', 'pdf2zh_next', 'wenyi'],  # Runtime validated per job.
            'supportsGlossaryUpload': True,
            'customServices': True,
            'maxConcurrentJobs': self._jobs.max_concurrent if hasattr(self, '_jobs') else 1,
            'llmFailover': failover,
            'llmRpm': rpm,
            'llmFailoverServices': FAILOVER_SERVICES if failover else [],
            'llmApiProtocols': llm_api_protocols_for_runtime(self._args, manager),
            'requestScopedConfig': True,
            'recoverableJobs': True,
        }), 200

    ##################################################################
    # 首页路由 / - 提供 index.html 前端进度监控页面
    ##################################################################
    def index(self):
        try:
            index_path = os.path.join(root_path, 'index.html')
            if os.path.exists(index_path):
                return send_file(index_path)
            else:
                return jsonify({'status': 'error', 'message': 'index.html not found'}), 404
        except Exception as e:
            return jsonify({'status': 'error', 'message': str(e)}), 500

    ##################################################################
    # SSE (Server-Sent Events) 端点 /events - 实时推送翻译进度给前端
    # index.html 通过 EventSource('/events') 接收数据
    ##################################################################
    def _with_pool_usage(self, task):
        # Only enrich a copy on read. Never persist every single model request.
        pools = getattr(self, 'account_pools', None)
        if pools and task.get('active'):
            usage = pools.active_usage(task['taskId'])
            if usage is not None:
                task['poolUsage'] = usage
        return task

    def _current_tasks(self):
        tasks = task_manager.get_active_tasks_list()
        if pools := getattr(self, 'account_pools', None):
            usage = pools.active_snapshots(t['taskId'] for t in tasks if t.get('active'))
            for task in tasks:
                if task.get('taskId') in usage:
                    task['poolUsage'] = usage[task['taskId']]
        return tasks

    def _event_frame(self):
        # All subscribers share at most one snapshot and serialization per second.
        with self._event_lock:
            if time.monotonic() >= self._event_until:
                data = {'type': 'tasks', 'data': self._current_tasks()}
                self._event_data = f"data: {json.dumps(data)}\n\n"
                self._event_until = time.monotonic() + 1
            return self._event_data

    def events(self):
        def generate():
            while True:
                try:
                    yield self._event_frame()
                    time.sleep(1)  # 每秒推送一次
                except GeneratorExit:
                    break
        return Response(
            generate(),
            mimetype='text/event-stream',
            headers={
                'Cache-Control': 'no-cache, no-store',
                'X-Accel-Buffering': 'no',
            },
        )

    ##################################################################
    # 历史记录 API /api/history - 供 index.html 前端获取翻译历史
    ##################################################################
    def get_history(self):
        return jsonify({'status': 'success', 'history': task_manager.get_history()})


    def task_cancel(self):
        data = request.get_json(silent=True)
        task_id = data.get('taskId') if isinstance(data, dict) else None
        if not isinstance(task_id, str) or not task_id.strip():
            return jsonify({'status': 'error', 'message': '缺少有效的任务编号。'}), 400
        task_id = task_id.strip()
        task = task_manager.get_task(task_id)
        if not task:
            return jsonify({'status': 'error', 'message': '找不到该任务，请查看翻译历史。'}), 404
        if not task.get('canCancel') and task.get('state') not in {'cancelling', 'cancelled'}:
            return jsonify({'status': 'error', 'message': '此任务当前无法取消，请查看任务状态。'}), 409
        state = task_manager.cancel_task(task_id)
        if state is None:
            return jsonify({'status': 'error', 'message': '任务已结束，无法取消。'}), 409
        self._jobs.finish_pending(task_id)
        state = (task_manager.get_task(task_id) or {}).get('state', state)
        return jsonify({'status': 'success', 'state': state,
                        'message': '已取消' if state == 'cancelled' else '已请求取消'}), 200

    def get_tasks(self):
        return jsonify({'status': 'success', 'tasks': self._current_tasks()})

    def get_task(self, task_id):
        task = task_manager.get_task_record(task_id)
        if task is None:
            return jsonify({'status': 'error', 'errorType': 'TaskNotFound'}), 404
        return jsonify({'status': 'success', 'task': self._with_pool_usage(task)})

    ##################################################################
    # 配置信息 API /api/config - 供 index.html 前端显示当前服务配置
    ##################################################################
    def get_task_log(self, task_id):
        task_id = str(task_id or '').strip()
        if not task_id:
            return jsonify({'status': 'error', 'message': '缺少有效的任务编号。'}), 400
        lines = get_task_log_lines(task_id, max_lines=160)
        task = task_manager.get_task_record(task_id)
        report = task_diagnostic_report(task or {'taskId': task_id}, lines,
                                       server_version=__version__,
                                       log_path=active_log_file() or os.path.join(root_path, 'logs', 'server.log'))
        return jsonify({
            'status': 'success',
            'taskId': task_id,
            'active': bool(task and task.get('active')),
            'lines': lines,
            'reportText': report,
        })

    ##################################################################
    # 配置信息 API /api/config - 供 index.html 前端显示当前服务配置
    ##################################################################
    def get_config(self):
        runtime_args = self._args
        enable_mirror = bool(getattr(runtime_args, 'enable_mirror', True))
        config_info = {
            'version': __version__,
            'port': getattr(runtime_args, 'port', PORT),
            'enable_venv': bool(getattr(runtime_args, 'enable_venv', enable_venv)),
            'env_tool': getattr(runtime_args, 'env_tool', default_env_tool),
            'enable_mirror': enable_mirror,
            'mirror_source': getattr(runtime_args, 'mirror_source', '-') if enable_mirror else '-',
            'skip_install': bool(getattr(runtime_args, 'skip_install', False)),
            'enable_winexe': bool(getattr(runtime_args, 'enable_winexe', False)),
            'max_concurrent_jobs': self._jobs.max_concurrent,
            'log_file': active_log_file() or os.path.join(root_path, 'logs', 'server.log'),
        }
        return jsonify({'status': 'success', 'config': config_info})

    def set_concurrency(self):
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or 'max_concurrent_jobs' not in data:
            return jsonify({'status': 'error', 'message': '缺少 max_concurrent_jobs 参数。'}), 400
        try:
            limit = clamp_max_concurrent_jobs(data['max_concurrent_jobs'])
        except ValueError as exc:
            return jsonify({'status': 'error', 'message': str(exc)}), 400
        with self._preference_lock:
            save_server_prefs(config_folder, {'max_concurrent_jobs': limit})
            self._jobs.configure_concurrency(limit)
            self._args.max_concurrent_jobs = limit
        return jsonify({'status': 'success', 'max_concurrent_jobs': self._jobs.max_concurrent}), 200

    def get_doctor(self):
        runtime_args = self._args
        recent_failures = [
            item for item in task_manager.get_history()
            if item.get('status') == 'failed'
        ][:5]
        report = run_server_doctor(
            root_path=root_path,
            args=runtime_args,
            server_version=__version__,
            output_folder=output_folder,
            config_folder=config_folder,
            recent_failures=recent_failures,
            task_log_reader=get_task_log_lines,
        )
        return jsonify(report), 200

    ##################################################################
    # 清除已保存的密钥 API /api/llm-api/clear
    # 插件删除 LLM API 配置后调用，避免 server 继续复用 config 文件里的旧 Key
    ##################################################################
    def llm_api_clear(self):
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({'status': 'error', 'message': 'Invalid JSON request'}), 400
        service = data.get('service')
        if not isinstance(service, str) or not service.strip():
            return jsonify({'status': 'error', 'message': 'service is required'}), 400
        service = service.strip()
        api_type = data.get('apiType')
        if api_type in CUSTOM_API_PROTOCOLS:
            # Custom gateways only write to a per-job copy. Neither their display
            # name nor the underlying adapter identifies a shared credential.
            return jsonify({'status': 'success', 'service': service, 'cleared': []}), 200
        if api_type not in (None, ''):
            return jsonify({'status': 'error', 'message': 'Unsupported API type'}), 400
        cleared, failed = [], []
        # Serialize each read-modify-replace cycle across concurrent Flask requests.
        with self._preference_lock:
            for engine in (pdf2zh, pdf2zh_next):
                try:
                    if clear_saved_credential(config_path[engine], engine, service):
                        cleared.append(engine)
                except Exception as exc:
                    # Parser diagnostics can contain the original configuration text.
                    logger.error("清除 %s 保存的密钥失败 (%s)", engine, type(exc).__name__)
                    failed.append(engine)
        if failed:
            return jsonify({
                'status': 'error',
                'cleared': cleared,
                'failed': failed,
                'message': f"Failed to clear saved credentials for {', '.join(failed)}",
            }), 500
        return jsonify({'status': 'success', 'service': service, 'cleared': cleared}), 200

    ##################################################################
    # Favicon 路由
    ##################################################################
    def favicon(self):
        favicon_path = os.path.join(root_path, 'favicon.svg')
        if os.path.exists(favicon_path):
            return send_file(favicon_path, mimetype='image/svg+xml')
        return '', 404

    ##################################################################
    # 提示音音频路由
    ##################################################################
    def notification_sound(self):
        sound_path = os.path.join(root_path, 'bo.mp3')
        if os.path.exists(sound_path):
            return send_file(sound_path, mimetype='audio/mpeg')
        return '', 404

    ##################################################################
    @staticmethod
    def _safe_upload_filename(raw_name):
        if not isinstance(raw_name, str):
            raise ValueError("Invalid PDF filename")
        name = raw_name.strip()
        if (
            not name
            or name in {'.', '..'}
            or '/' in name
            or '\\' in name
            or os.path.basename(name) != name
        ):
            raise ValueError("Invalid PDF filename")
        if not name.lower().endswith('.pdf'):
            raise ValueError("Only PDF uploads are accepted")
        return name

    def process_request(self, task_id=None):
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            raise ValueError("Invalid JSON request")
        plan = None
        if 'accountPool' in data:
            if (not task_id or not self.account_pools or not self._local_pool_client()
                    or data.get('engine') != pdf2zh_next
                    or any(key in data for key in ('llm_api', 'llm_failover', 'llm_fallbacks'))):
                raise ValueError('仅本机 Next 翻译可使用已配置的账号池，请勿混用主备或单独凭据。')
            plan = self.account_pools.select(data['accountPool'])
            if not pool_runtime_available(self._args, getattr(self, 'env_manager', None)):
                raise ValueError('账号池需要配套的本地 Next 和 BabelDOC 版本。')
            # Only the task's route on this listener and a temporary token go to the child.
            data = {**data, 'next_service': 'openaicompatible',
                    'llm_api': {'configMode': 'replace', 'model': plan.model}}
        config = Config(data)
        if plan:
            config.service = plan.name
            config.pool_plan = plan
            config.warnings.append('账号池使用独立配置，已忽略服务端 config.toml 中的自定义设置。')
        if config.engine == pdf2zh_next:
            state = Path(output_folder).resolve() / '.task-state'
            state.mkdir(parents=True, exist_ok=True)
            config.layout_state_dir = str(state)
            if plan:
                config.layout_lock = str(state / 'layout.lock')
                config.layout_concurrency = self.account_pools.layout_concurrency
        # 插件未下发 API Key 时会静默复用 config 文件里的旧 Key，这里提前提示。
        config.detect_saved_credential_reuse(config_path.get(config.engine))
        if 'glossaryCsv' in data:
            if config.engine != pdf2zh_next:
                raise ValueError("自定义术语表需要使用 pdf2zh_next 引擎。")
            config.glossary_csv = validate_glossary_csv(data['glossaryCsv'])

        if config.engine == 'wenyi' and not task_id:
            raise ValueError("Wenyi v1 supports translation only, not crop or compare operations")
        file_name = self._safe_upload_filename(data.get('fileName'))
        file_content = data.get('fileContent', '')
        if not isinstance(file_content, str):
            raise ValueError("Invalid PDF content")
        if file_content.startswith('data:application/pdf;base64,'):
            file_content = file_content[len('data:application/pdf;base64,'):]
        try:
            decoded = base64.b64decode(''.join(file_content.split()), validate=True)
        except Exception as exc:
            raise ValueError(f"Invalid PDF content: {exc}") from exc

        if config.engine == 'wenyi':
            base = str(self.wenyi.workspace(task_id))
        else:
            config.job_files = _JobFiles(output_folder, file_name)
            if config.engine == pdf2zh_next:
                library = plan.library if plan else data.get('layoutLibraryId')
                # Cache only local jobs with an explicit library. The caller never supplies a path.
                if (type(library) is int and 0 < library < 2**53 and not config.ignore_cache
                        and request.remote_addr in ('127.0.0.1', '::1')
                        and request.headers.get('Origin') in (None, 'chrome://zotero')
                        and getattr(self._args, 'host', '127.0.0.1') in ('127.0.0.1', 'localhost', '::1')):
                    config.layout_cache_key = f'{library}-{hashlib.sha256(decoded).hexdigest()}'
                # Next opts into recovery only after the engine and its report succeed.
                config.job_files.allow_recovery(())
            base = str(config.job_files.directory)
        config.output_dir = base
        input_path = os.path.abspath(os.path.join(base, file_name))
        try:
            if os.path.commonpath([base, input_path]) != base:
                raise ValueError("Invalid PDF filename")
        except ValueError:
            self._cleanup_job_files(config)
            raise ValueError("Invalid PDF filename")

        try:
            with open(input_path, 'wb') as f:
                f.write(decoded)
        except Exception:
            self._cleanup_job_files(config)
            raise

        return input_path, config

    def _existing_output_files(self, paths):
        existing = []
        for path in paths or []:
            if path and os.path.exists(path):
                existing.append(os.path.abspath(path))
        return existing

    @staticmethod
    def _cleanup_job_files(config):
        workspace = getattr(config, 'job_files', None)
        if workspace is not None:
            try:
                if not workspace.results_published and not getattr(config, 'cancelled', False):
                    workspace.preserve_outputs(getattr(config, 'save_auto_extracted_glossary', False))
                workspace.cleanup()
            except OSError as exc:
                print(f"⚠️ 保存或清理任务文件失败，目录保留在 {workspace.directory}: {exc}")

    def _success_files_payload(self, paths, config=None):
        existing = self._existing_output_files(paths)
        workspace = getattr(config, 'job_files', None)
        if workspace is not None:
            existing = workspace.publish(existing)
            # Saving the extracted glossary is a separate user choice. Keep
            # those CSVs on disk even though Zotero only imports PDF results.
            if getattr(config, 'save_auto_extracted_glossary', False):
                workspace.publish(workspace.directory.glob('*.glossary.csv'))
            workspace.results_published = bool(existing)
        return {
            'status': 'success',
            'fileList': [os.path.basename(p) for p in existing],
            'outputDir': os.path.abspath(output_folder),
            'filePaths': existing,
        }

    def _build_task_info(self, task_id, input_path, config, engine, start_time):
        output_types = []
        if config.mono: output_types.append('mono')
        if config.dual: output_types.append('dual')
        if config.mono_cut: output_types.append('mono-cut')
        if config.dual_cut: output_types.append('dual-cut')
        if config.compare: output_types.append('compare')
        if config.crop_compare: output_types.append('crop-compare')
        config_summary = {
            'sourceLang': config.sourceLang,
            'targetLang': config.targetLang,
            'outputTypes': output_types,
        }
        if engine == pdf2zh:
            config_summary['threadNum'] = config.thread_num
            config_summary['babeldoc'] = config.babeldoc
        elif engine == pdf2zh_next:
            config_summary['qps'] = config.qps
            config_summary['dualMode'] = config.dual_mode
            config_summary['noWatermark'] = config.no_watermark
            config_summary['ocr'] = config.ocr or config.auto_ocr
            config_summary['poolSize'] = config.pool_size
        if config.skip_last_pages and config.skip_last_pages > 0:
            config_summary['skipLastPages'] = config.skip_last_pages

        model_name = config.llm_api.get('model', '')
        service = config.service
        if not model_name:
            if service == 'siliconflowfree':
                model_name = 'siliconflowfree (免费服务)'
            elif service == 'bing':
                model_name = 'Bing 翻译'
            elif service == 'google':
                model_name = 'Google 翻译'
            else:
                model_name = f'{service} (默认模型)'

        task_record = {
            'taskId': task_id,
            'active': True,
            'finished': False,
            'fileName': os.path.basename(input_path),
            'engine': engine,
            'service': config.service,
            'modelName': model_name,
            'startTime': start_time.astimezone().isoformat(),
            'progress': 0,
            'state': 'queued',
            'status': 'queued',
            'message': '正在等待可用的运行槽位…',
            'config': config_summary,
            'warnings': list(getattr(config, 'warnings', []) or []),
        }
        return task_record

    @staticmethod
    def _truthy_flag(value):
        if value is True:
            return True
        if value is False or value is None:
            return False
        return str(value).strip().lower() in {'1', 'true', 'yes', 'async', 'accepted'}

    def _client_wants_async_job(self):
        # 新插件会带 asyncJob=true 或 X-PDF2zh-Protocol: accepted。
        # 旧官方插件 / DCC 4.0.3 都没有这个标记，必须同步返回 success+fileList，
        # 否则它们会把 accepted 当成失败，条目下挂不上文件。
        header = (request.headers.get('X-PDF2zh-Protocol') or '').strip().lower()
        if header in {'accepted', 'async'}:
            return True
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            return False
        if 'asyncJob' in data:
            return self._truthy_flag(data.get('asyncJob'))
        protocol = str(data.get('clientProtocol') or '').strip().lower()
        return protocol in {'accepted', 'async'}

    def _run_job(self, task_id, worker, context, config):
        try:
            with task_log_context(task_id), task_manager.bind_current_task(task_id):
                if task_manager.start_task(task_id):
                    append_task_log(task_id, f"开始处理 {context}")
                    if getattr(config, 'pool_plan', None):
                        with self.account_pools.job(config.pool_plan, task_id) as lease:
                            config.llm_api.update(apiUrl=lease.base_url, apiKey=lease.token)
                            config.pool_lease = lease
                            task_manager.register_stopper(task_id, lease.cancel)
                            payload = worker()
                    else:
                        payload = worker()
                else:
                    payload = {'status': 'cancelled'}
            if not payload or payload.get('status') not in {'success', 'error', 'cancelled'}:
                raise RuntimeError('Server 未返回任务结果。请查看任务日志。')
        except Exception as exc:
            if (task_manager.get_task(task_id) or {}).get('state') == 'cancelling':
                payload = {'status': 'cancelled'}
            else:
                payload = self._exception_payload(exc, context=context, task_id=task_id)
                append_task_log(task_id, payload.get('userMessage') or payload['errorType'])
                task_manager.complete_task(
                    task_id, 'failed', payload['message'], error=payload['message'], result=payload,
                )
        finally:
            config.cancelled = (task_manager.get_task(task_id) or {}).get('state') == 'cancelling'
            self._cleanup_job_files(config)
            clear_engine_tail(task_id)
        if task_manager.finish_cancellation(task_id):
            append_task_log(task_id, '已取消')
            return {'status': 'cancelled'}
        return payload

    def _submit_job(self, context, prepare):
        """Apply the same admission and file ownership rules to every queued route."""
        translation = context == '/translate'
        request_id = request.headers.get('X-PDF2zh-Request-Id') if translation else None
        task_id = str(uuid.uuid4())
        config = future = None
        try:
            with self._jobs.reserve() as schedule:
                if schedule is None and not (request_id and task_manager.has_submission(request_id)):
                    return jsonify({
                        'status': 'error', 'errorType': 'JobQueueFull',
                        'message': '翻译队列已满。请等待已提交的任务完成后重试。',
                    }), 429, {'Retry-After': '10'}
                # A replay bypasses process_request. Authenticate it before looking up its task.
                data = request.get_json(silent=True) if translation else None
                if isinstance(data, dict) and 'accountPool' in data and not self._local_pool_client():
                    return jsonify(status='error', message='账号池需要本机授权，请重新检查连接。'), 403
                if request_id and not re.fullmatch(r'[a-zA-Z0-9_-]{22,64}', request_id):
                    raise ValueError('无效的翻译请求编号。')
                async_job = self._client_wants_async_job()
                if request_id:
                    if not async_job:
                        raise ValueError('翻译请求编号要求使用异步任务协议。')
                    digest = hashlib.sha256(request.get_data()).hexdigest()
                    original = task_manager.claim_request(request_id, digest, task_id)
                    if original != task_id:
                        existing = task_manager.get_task_record(original) or {}
                        return jsonify(status='accepted', taskId=original, canCancel=bool(existing.get('canCancel'))), 200

                start_time = datetime.now()
                input_path, config = self.process_request(task_id if translation else None)
                worker = prepare(task_id, input_path, config)
                info = self._build_task_info(task_id, input_path, config, config.engine, start_time)
                external_next = config.engine == pdf2zh_next and (
                    (getattr(self._args, 'enable_winexe', False) and os.path.exists(self._args.winexe_path))
                    or (not self._args.enable_venv and os.environ.get('ZOTERO_PDF2ZH_DELEGATED_NEXT') == '1')
                )
                info['canCancel'] = translation and not external_next
                stopper = None
                if config.engine == 'wenyi':
                    config.cancel_event = threading.Event()
                    stopper = config.cancel_event.set
                task_manager.add_task(task_id, info, stopper=stopper)
                future = schedule(partial(self._run_job, task_id, worker, context, config), task_id)

            if async_job:
                payload = {'status': 'accepted', 'taskId': task_id, 'canCancel': info['canCancel']}
                if info.get('warnings'):
                    payload['warnings'] = info['warnings']
                return jsonify(payload), 200
            payload = future.result()
            return jsonify(payload), 500 if payload.get('status') == 'error' else 200
        except TaskRequestConflict as exc:
            return jsonify({'status': 'error', 'message': str(exc)}), 409
        except InvalidPDFOperation as exc:
            return jsonify({'status': 'error', 'errorType': 'InvalidPDFOperation',
                            'message': str(exc)}), exc.status_code
        except Exception as exc:
            task_manager.complete_task(task_id, 'failed', str(exc), error=str(exc))
            return self._handle_exception(exc, context=context)
        finally:
            if config is not None and future is None:
                self._cleanup_job_files(config)

    def _complete_job_files(self, task_id, paths, message, config=None, *, quality=None, checked=()):
        pending = [path for path in paths if path not in checked]
        if pending or not paths:
            self._require_output_files(pending, task_id)
        if getattr(config, 'job_files', None) and not task_manager.begin_publication(task_id):
            return {'status': 'cancelled'}
        payload = self._success_files_payload(paths, config)
        if quality is not None:
            payload["quality"] = quality
        task = task_manager.get_task(task_id) or {}
        if task.get('failover'):
            payload['failover'] = task['failover']
        warnings = task.get('warnings')
        if warnings:
            payload['warnings'] = list(warnings)
        if not payload['fileList']:
            message = 'Server 没有生成可返回的 PDF。请先查看任务日志和输出目录。'
            task_manager.complete_task(task_id, 'failed', message, error=message)
            return {'status': 'error', 'message': message}
        committed = task_manager.complete_task(
            task_id,
            'success',
            message,
            file_list=payload['fileList'],
            file_paths=payload['filePaths'],
            output_dir=payload['outputDir'],
            result=payload,
        )
        if committed:
            append_task_log(task_id, message)
            return payload
        if (task_manager.get_task_record(task_id) or {}).get('state') in {'cancelling', 'cancelled'}:
            return {'status': 'cancelled'}
        raise RuntimeError('无法确认任务结果。请在输出目录查看已生成的文件。')

    def translated_info(self):
        # 列出 translated 目录里的 PDF，供网页预览 / 排障使用
        try:
            stem = (request.args.get('stem') or '').strip()
            base = os.path.abspath(output_folder)
            files = []
            if os.path.isdir(base):
                for name in os.listdir(base):
                    if not name.lower().endswith('.pdf'):
                        continue
                    bare_name = re.sub(r'^job-[0-9a-f]{32}\.', '', name)
                    if stem and not any(
                        candidate.startswith(stem + separator)
                        for candidate in (name, bare_name) for separator in ('-', '.', '_')
                    ):
                        continue
                    full = os.path.abspath(os.path.join(base, name))
                    try:
                        if os.path.commonpath([base, full]) != base:
                            continue
                    except ValueError:
                        continue
                    if not os.path.isfile(full):
                        continue
                    files.append({
                        'fileName': name,
                        'filePath': full,
                        'size': os.path.getsize(full),
                        'mtime': os.path.getmtime(full),
                    })
            files.sort(key=lambda item: item['mtime'], reverse=True)
            return jsonify({
                'status': 'ok',
                'outputDir': base,
                'files': files,
            }), 200
        except Exception as e:
            traceback.print_exc()
            return jsonify({'status': 'error', 'message': str(e)}), 500

    # 下载文件 /translatedFile/<filename>
    # 支持 ?preview=true 参数用于 index.html 的在线预览功能
    def download_file(self, filename):
        try:
            # Flask/Werkzeug has already decoded the route parameter once.
            # Decoding again would reinterpret literal names such as "%2F.pdf"
            # and break cross-platform downloads.
            filename = os.path.basename(filename or '')
            if not filename.lower().endswith(('.pdf', '.glossary.csv')):
                return jsonify({'status': 'error', 'message': 'Invalid path'}), 400
            base = os.path.abspath(output_folder)
            full = os.path.abspath(os.path.join(output_folder, filename))
            # 防止目录穿越
            if os.path.commonpath([base, full]) != base:
                return jsonify({'status': 'error', 'message': 'Invalid path'}), 400

            if os.path.isfile(full) and not os.path.islink(full):
                # 如果 preview=true，则以内联方式返回（用于浏览器内预览）
                is_preview = request.args.get('preview') == 'true'
                return send_file(full, as_attachment=not is_preview)
            # 新增：不存在时明确返回 404，而不是什么都不返回
            return jsonify({'status': 'error', 'message': f'File not found: {filename}'}), 404
        except Exception as e:
            traceback.print_exc()
            return jsonify({'status': 'error', 'message': str(e)}), 500

    ############################# 核心逻辑 #############################
    # 翻译 /translate
    def translate(self):
        return self._submit_job('/translate', self._prepare_translation)

    def _prepare_translation(self, task_id, input_path, config):
        if self.get_filetype(input_path) != 'origin':
            raise ValueError('Input file must be an original PDF file.')
        if not any((config.mono, config.dual, config.mono_cut, config.dual_cut, config.crop_compare, config.compare)):
            raise ValueError('请在「默认生成文件」中至少选择一种 PDF，再开始翻译。')
        return partial(self._execute_translate_job, task_id, input_path, config, config.engine)

    def _execute_translate_job(self, task_id, input_path, config, engine):
        quality = None
        checked = ()
        if engine == 'wenyi':
            _line = _ProgressLine()
            def wenyi_progress(updates):
                task_manager.update_task(task_id, updates)
                message = updates.get('message') if isinstance(updates, dict) else None
                if message:
                    _line.write(
                        f"📖 [wenyi {task_id[:8]}] {updates.get('progress', '?')}% {message}",
                        message,
                    )
            try:
                fileList = self.wenyi.translate(
                    input_path, config, task_id, wenyi_progress, cancel_event=config.cancel_event,
                )
            finally:
                _line.finish()
        elif engine == pdf2zh:
            mono, dual = self.translate_pdf(input_path, config, task_id)
            checked = (mono, dual)
            native = self._default_dual_mode(config)
            products = {"mono": mono}
            need_tb = config.dual_cut or config.crop_compare or (config.dual and config.dual_mode == "TB")
            need_lr = config.compare or (config.dual and config.dual_mode == "LR")
            if need_tb:
                tb = self._ensure_dual_layout(dual, config, "TB", native)
                if config.dual_mode == "TB":
                    products["dual"] = tb
            if need_lr:
                lr = self._ensure_dual_layout(dual, config, "LR", native)
                if config.dual_mode == "LR":
                    products["dual"] = lr
            for key in ("mono_cut", "dual_cut", "crop_compare"):
                if getattr(config, key):
                    source, kind = (mono, "mono") if key == "mono_cut" else (tb, "dual")
                    product = key.replace("_", "-")
                    target = self.get_filename_after_process(source, product, engine)
                    self.cropper.crop_pdf(config, source, kind, target, product)
                    products[key] = target
            if config.compare:
                products["compare"] = self._write_side_by_side(lr, config, engine, "LR")
            fileList = [products[key] for key in plan_outputs(config).products]

        elif engine == pdf2zh_next:
            print("🔍 [Zotero PDF2zh Server] PDF2zh_next 开始翻译文件...")
            plan = plan_outputs(config)
            result = self.translate_pdf_next(input_path, config, task_id, plan=plan)
            quality = result.quality
            dual = result.dual
            if dual:
                dual = self._canonicalize_pdf2zh_next_dual(result.dual, plan.dual_mode)
                config.job_files.replace_recovery_path(result.dual, dual)
            checked = tuple(path for path in (result.mono, dual) if path)
            fileList = build_next_products(
                plan, result.mono, dual, config, cropper=self.cropper,
                filename=partial(self.get_filename_after_process, engine=engine),
                validate=partial(self._require_output_files, task_id=task_id),
            )
        else:
            raise ValueError(f"Unsupported translation engine: {engine}")

        return self._complete_job_files(
            task_id, fileList, f'成功生成 {len(fileList)} 个文件', config=config,
            quality=quality, checked=checked,
        )

    def _handle_exception(self, exc, status_code=None, context=None):
        if isinstance(exc, ClientDisconnected):
            return jsonify({'status': 'error', 'message': '连接在上传完成前中断。'}), 400
        if isinstance(exc, RequestEntityTooLarge):
            return jsonify({
                'status': 'error', 'message': 'PDF 超出 Server 的上传请求大小上限。',
            }), 413
        if status_code is None:
            status_code = 400 if isinstance(exc, ValueError) else 500
        return jsonify(self._exception_payload(exc, context=context)), status_code

    @staticmethod
    def _classify_exc(exc, task_id=None):
        """从异常（优先引擎 stderr）提取用户可读的错误解读。"""
        blob = str(exc.stderr) if isinstance(exc, subprocess.CalledProcessError) and exc.stderr else str(exc)
        if task_id:
            blob = f"{blob}\n{recent_engine_output(30, task_id=task_id)}"
        return classify_error_blob(blob)

    def _exception_payload(self, exc, context=None, task_id=None):
        snapshot = (task_manager.get_task(task_id) or {}).get('failover') if task_id else None
        if snapshot and snapshot['state'] == 'exhausted':
            message = exhaustion_message(snapshot)
            return {'status': 'error', 'ok': False, 'message': message, 'userMessage': message,
                    'errorType': 'ProviderExhausted', 'errorCode': 'LLM_FAILOVER_EXHAUSTED',
                    'failover': snapshot, 'hint': '请检查服务状态或稍后重试。已启用的翻译缓存仍可复用。'}
        if isinstance(exc, TranslationReportError):
            return {'status': 'error', 'ok': False, 'message': str(exc),
                    **error_info('TRANSLATION_REPORT_INVALID')}
        if isinstance(exc, TranslationQualityError):
            return {'status': 'error', 'ok': False, 'message': str(exc),
                    **exc.info, 'quality': exc.quality}
        classified = self._classify_exc(exc, task_id=task_id)
        if classified['errorCode'] in (
            'API_RATE_LIMIT', 'API_QUOTA_EXCEEDED', 'API_UPSTREAM_FAILED',
            'API_GATEWAY_TIMEOUT', 'API_SERVICE_UNAVAILABLE', 'API_QUEUE_TIMEOUT',
        ):
            # The exception can include the engine command or a provider response.
            info = {'errorType': type(exc).__name__, 'message': classified['userMessage']}
        else:
            if context:
                print(f"⚠️ [Zotero PDF2zh Server] {context} Error: {exc}")
            else:
                print(f"⚠️ [Zotero PDF2zh Server] Error: {exc}")
            traceback.print_exception(type(exc), exc, exc.__traceback__)
            info = self._derive_error_info(exc)
        payload = {
            'status': 'error',
            'ok': False,
            'message': info['message'],
        }
        # 附加用户可读的错误解读 (#363 类问题: 用户看不懂引擎报错)。
        if classified.get('errorCode') not in (None, '', 'UNKNOWN_ERROR'):
            payload.update(classified)
            print(f"💡 [Zotero PDF2zh Server] 错误解读: [{classified['errorCode']}] {classified['userMessage']}")
        error_type = info.get('errorType')
        if error_type:
            payload['errorType'] = error_type
        if isinstance(exc, subprocess.CalledProcessError):
            payload['exitCode'] = exc.returncode
        if task_id and 'errorCode' not in payload:
            task = task_manager.get_task(task_id)
            try:
                payload['errorFingerprint'] = record_unknown_error(
                    str(exc), engine=task['engine'], service=task['service'],
                    error_type=payload['errorType'], exit_code=payload.get('exitCode'),
                    log_dir=str(Path(output_folder) / '.task-state'),
                )
            except (OSError, ValueError) as ledger_error:
                logger.warning("无法保存错误指纹 %s", ledger_error)
        return payload

    def _derive_error_info(self, exc):
        parts = []
        if isinstance(exc, subprocess.CalledProcessError) and getattr(exc, 'stderr', None):
            stderr = exc.stderr
            parts.append(stderr.decode("utf-8", errors="replace") if isinstance(stderr, bytes) else stderr)
        formatted = ''.join(traceback.format_exception(type(exc), exc, exc.__traceback__))
        if formatted:
            parts.append(formatted)
        blob = '\n'.join(part for part in parts if part)

        ve_msg = self._extract_value_error(blob)
        if ve_msg:
            return {
                'errorType': 'ValueError',
                'message': ve_msg,
            }

        if not isinstance(exc, subprocess.CalledProcessError) and str(exc).strip():
            return {
                'errorType': exc.__class__.__name__,
                'message': str(exc).strip(),
            }

        def _tail_readable(text):
            lines = [ln.rstrip() for ln in text.splitlines()]
            for ln in reversed(lines):
                if not ln:
                    continue
                if ln.startswith(('Traceback', 'File ')):
                    continue
                return ln
            return str(exc).strip() or exc.__class__.__name__

        fallback_message = _tail_readable(blob) if blob else (str(exc).strip() or exc.__class__.__name__)
        return {
            'errorType': exc.__class__.__name__,
            'message': fallback_message,
        }

    @staticmethod
    def _extract_value_error(blob):
        if not blob:
            return None
        if not isinstance(blob, str):
            blob = str(blob)

        matches = list(_VALUE_ERROR_RE.finditer(blob))
        if not matches:
            return None

        match = matches[-1]
        msg = match.group('msg').strip()

        tail_lines = []
        for line in blob[match.end():].splitlines():
            if not line:
                break
            if line.startswith('Traceback') or _VALUE_ERROR_RE.match(line):
                break
            if line[:1] in (' ', '\t') or line.startswith('^'):
                tail_lines.append(line.strip())
            else:
                break

        if tail_lines:
            msg += ' ' + ' '.join(tail_lines)

        return msg or None

    # 裁剪 /crop
    def crop(self):
        return self._submit_job('/crop', self._prepare_crop)

    def _prepare_crop(self, task_id, input_path, config):
        kind = self.get_filetype(input_path)
        product = self.get_filetype_after_crop(input_path)
        if product == 'unknown':
            raise InvalidPDFOperation(f'当前 PDF 类型 {kind} 不能再次执行裁剪。请选择原文、mono 或 dual 文件。')
        return partial(self._execute_crop_job, task_id, input_path, config, kind, product)

    def _execute_crop_job(self, task_id, input_path, config, kind, product):
        source = input_path
        if kind == 'dual':
            source = self._ensure_dual_layout(input_path, config, 'TB')
        target = self.get_filename_after_process(input_path, product, config.engine)
        self.cropper.crop_pdf(config, source, kind, target, product)
        return self._complete_job_files(task_id, [target], f'成功生成 {os.path.basename(target)}', config)

    def crop_compare(self):
        return self._submit_job('/crop-compare', self._prepare_crop_compare)

    def _prepare_crop_compare(self, task_id, input_path, config):
        infile_type = self.get_filetype(input_path)
        if infile_type == 'crop-compare':
            raise InvalidPDFOperation('该 PDF 已经是“裁剪后双语对照”结果，无需再次执行 crop-compare。请选择原文或 dual 附件。', 409)
        if infile_type not in {'origin', 'dual', 'dual-cut'}:
            raise InvalidPDFOperation(f'当前 PDF 类型 {infile_type} 不能执行 crop-compare。请选择原文、dual 或 dual-cut 文件。')
        return partial(self._execute_crop_compare_job, task_id, input_path, config, config.engine, infile_type)

    def _execute_crop_compare_job(self, task_id, input_path, config, engine, infile_type):
        generated_tb = infile_type == 'origin' and engine == pdf2zh_next
        if infile_type == 'origin':
            if engine != pdf2zh_next:
                config.engine = 'pdf2zh'
                fileList = self.translate_pdf(input_path, config, task_id)
                input_path = fileList[1]
                if not os.path.exists(input_path):
                    raise FileNotFoundError(f'Dual file not found: {input_path}')
            else:
                # crop-compare internally requires alternating-page TB dual.
                input_path = self.translate_pdf_next(
                    input_path, config, task_id, plan=OutputPlan(('dual',), 'TB'), report=False,
                ).dual

        infile_type = self.get_filetype(input_path)
        if infile_type == 'dual-cut':
            new_path = self.get_filename_after_process(input_path, 'crop-compare', engine)
            self.cropper.merge_pdf(input_path, new_path)
        elif infile_type == 'dual':
            source_path = input_path
            if not generated_tb and self.get_dual_mode(input_path, self._default_dual_mode(config)) == 'LR':
                _, source_path = self.cropper.pdf_dual_mode(input_path, 'LR', 'TB')
            new_path = self.get_filename_after_process(input_path, 'crop-compare', engine)
            self.cropper.crop_pdf(config, source_path, 'dual', new_path, 'crop-compare')
        else:
            raise ValueError(f'当前 PDF 类型 {infile_type} 不能执行 crop-compare。请选择原文、dual 或 dual-cut 文件。')

        if not os.path.exists(new_path):
            raise RuntimeError(f'Crop-compare failed: {new_path} not found')
        fileName = os.path.basename(new_path)
        size = os.path.getsize(new_path)
        print(f"🐲 双语对照成功(裁剪后拼接), 生成文件: {fileName}, 大小为: {size/1024.0/1024.0:.2f} MB")
        return self._complete_job_files(
            task_id, [new_path], f'成功生成 {fileName}', config=config
        )

    # /compare
    def compare(self):
        return self._submit_job('/compare', self._prepare_compare)

    def _prepare_compare(self, task_id, input_path, config):
        infile_type = self.get_filetype(input_path)
        if infile_type == 'compare':
            raise InvalidPDFOperation('该 PDF 已经是双语对照结果，无需再次执行 compare。请选择原文或 dual 附件。', 409)
        if infile_type not in {'origin', 'dual'}:
            raise InvalidPDFOperation(f'当前 PDF 类型 {infile_type} 不能执行 compare。请选择原文或 dual 文件。')
        return partial(self._execute_compare_job, task_id, input_path, config, config.engine, infile_type)

    def _execute_compare_job(self, task_id, input_path, config, engine, infile_type):
        if infile_type == 'origin':
            if engine != pdf2zh_next:
                config.engine = 'pdf2zh'
                fileList = self.translate_pdf(input_path, config, task_id)
                input_path = fileList[1]
                if not os.path.exists(input_path):
                    raise FileNotFoundError(f'Dual file not found: {input_path}')
            else:
                dual_path = self.translate_pdf_next(
                    input_path, config, task_id, plan=OutputPlan(('dual',), 'LR'), report=False,
                ).dual
                new_path = self.get_filename_after_process(input_path, 'compare', engine)
                if os.path.exists(new_path):
                    os.remove(new_path)
                os.replace(dual_path, new_path)
                config.job_files.replace_recovery_path(dual_path, new_path)
                fileName = os.path.basename(new_path)
                print(f"🐲 双语对照成功, 生成文件: {fileName}, 大小为: {os.path.getsize(new_path)/1024.0/1024.0:.2f} MB")
                return self._complete_job_files(
                    task_id, [new_path], f'成功生成 {fileName}', config=config, checked=(new_path,)
                )

        infile_type = self.get_filetype(input_path)
        if infile_type != 'dual':
            raise ValueError(f'当前 PDF 类型 {infile_type} 不能执行 compare。请选择原文或 dual 文件。')

        new_path = self.get_filename_after_process(input_path, 'compare', engine)
        if self.get_dual_mode(input_path, self._default_dual_mode(config)) == 'LR':
            if os.path.exists(new_path):
                os.remove(new_path)
            shutil.copyfile(input_path, new_path)
        else:
            source_order = getattr(config, 'dual_source_trans_first', None)
            self.cropper.merge_pdf(
                input_path, new_path,
                trans_first=source_order is None or config.trans_first == source_order,
            )

        if not os.path.exists(new_path):
            raise RuntimeError(f'Compare failed: {new_path} not found')
        fileName = os.path.basename(new_path)
        print(f"🐲 双语对照成功, 生成文件: {fileName}, 大小为: {os.path.getsize(new_path)/1024.0/1024.0:.2f} MB")
        return self._complete_job_files(
            task_id, [new_path], f'成功生成 {fileName}', config=config
        )

    # 产物后缀必须以完整分隔符(连字符/点)结尾才算; 长后缀在前防串扰。
    # 与插件端 classifyPDFFileName 规则保持一致。
    _PRODUCT_SUFFIXES = (
        ('-mono-cut.pdf', 'mono-cut'), ('.mono-cut.pdf', 'mono-cut'),
        ('-dual-cut.pdf', 'dual-cut'), ('.dual-cut.pdf', 'dual-cut'),
        ('-crop-compare.pdf', 'crop-compare'), ('.crop-compare.pdf', 'crop-compare'),
        ('-compare.pdf', 'compare'), ('.compare.pdf', 'compare'),
        ('-cut.pdf', 'origin-cut'), ('.cut.pdf', 'origin-cut'),
        ('-mono.pdf', 'mono'), ('.mono.pdf', 'mono'),
        ('-dual.pdf', 'dual'), ('.dual.pdf', 'dual'),
        ('.lr_dual.pdf', 'dual'), ('.tb_dual.pdf', 'dual'),
    )

    def get_filetype(self, path):
        name = os.path.basename(str(path)).lower()
        for suffix, filetype in self._PRODUCT_SUFFIXES:
            if name.endswith(suffix):
                return filetype
        return 'origin'

    @staticmethod
    def _default_dual_mode(config):
        # Native pdf2zh 1.x emits alternating pages. Its BabelDOC path emits the
        # side-by-side dual used by pdf2zh_next's LR mode. The next-engine
        # preference must not relabel either of those files.
        if config.engine == pdf2zh:
            return 'LR' if config.babeldoc else 'TB'
        return config.dual_mode

    def _merge_trans_first(self, config):
        """Put the translated page on the left only when that is the saved order."""
        source_order = getattr(config, 'dual_source_trans_first', None)
        if source_order is None and getattr(config, 'engine', None) == pdf2zh and not getattr(config, 'babeldoc', False):
            source_order = False
        return source_order is None or bool(getattr(config, 'trans_first', False)) == source_order

    def _ensure_dual_layout(self, dual_path, config, target, native=None):
        """Return the dual PDF in ``target`` layout, stitching when necessary.

        pdf2zh 1.x emits alternating pages, so a left-right request is stitched
        from those pages. BabelDOC and pdf2zh_next can emit a side-by-side page;
        an alternating request is split from that page. Matching layouts are reused.
        """
        source = self.get_dual_mode(dual_path, native or self._default_dual_mode(config))
        if source == target:
            return dual_path
        lr_path, tb_path = self.cropper.pdf_dual_mode(
            dual_path, source, target, trans_first=self._merge_trans_first(config),
        )
        return tb_path if target == 'TB' else lr_path

    def _write_side_by_side(self, dual_path, config, engine, layout=None):
        """Publish the left-right form under the compare filename."""
        layout = str(layout or self.get_dual_mode(
            dual_path, self._default_dual_mode(config),
        )).upper()
        source = dual_path if layout == 'LR' else self._ensure_dual_layout(
            dual_path, config, 'LR', layout,
        )
        compare_path = self.get_filename_after_process(dual_path, 'compare', engine)
        shutil.copyfile(source, compare_path)
        return compare_path

    def get_dual_mode(self, path, fallback='TB'):
        name = os.path.basename(str(path)).lower()
        if name.endswith('.lr_dual.pdf'):
            return 'LR'
        if name.endswith(('.tb_dual.pdf', '-dual.pdf')):
            return 'TB'
        mode = str(fallback or 'TB').upper()
        return mode if mode in {'LR', 'TB'} else 'TB'

    def _canonicalize_pdf2zh_next_dual(self, dual_path, mode):
        mode = 'LR' if str(mode).upper() == 'LR' else 'TB'
        path = str(dual_path)
        if path.endswith('.LR_dual.pdf') or path.endswith('.TB_dual.pdf'):
            current = self.get_dual_mode(path)
            if current == mode:
                return path
            lr_path, tb_path = self.cropper.pdf_dual_mode(path, current, mode)
            return lr_path if mode == 'LR' else tb_path
        if path.endswith('.dual.pdf'):
            target = path[:-len('.dual.pdf')] + f'.{mode}_dual.pdf'
        else:
            target = path[:-4] + f'.{mode}_dual.pdf' if path.endswith('.pdf') else path + f'.{mode}_dual.pdf'
        os.replace(path, target)
        return target

    def get_filetype_after_crop(self, path):
        filetype = self.get_filetype(path)
        print(f"🔍 [Zotero PDF2zh Server] 获取文件类型: {filetype} from {path}")
        if filetype == 'origin':
            return 'origin-cut'
        if filetype == 'mono':
            return 'mono-cut'
        if filetype == 'dual':
            return 'dual-cut'
        return 'unknown'

    def get_filetype_after_cropCompare(self, path):
        filetype = self.get_filetype(path)
        if filetype in {'origin', 'dual', 'dual-cut'}:
            return 'crop-compare'
        return 'unknown'

    def get_filetype_after_compare(self, path):
        filetype = self.get_filetype(path)
        if filetype in {'origin', 'dual'}:
            return 'compare'
        return 'unknown'

    def get_filename_after_process(self, inpath, outtype, engine):
        inpath = str(inpath)
        leaf = os.path.basename(inpath).lower()
        divider = '.' if engine == pdf2zh_next else '-'
        suffix = 'cut' if outtype == 'origin-cut' else outtype
        for ending, _ in self._PRODUCT_SUFFIXES:
            if leaf.endswith(ending):
                if ending not in ('.lr_dual.pdf', '.tb_dual.pdf'):
                    divider = ending[0]
                return inpath[:-len(ending)] + divider + suffix + '.pdf'
        return os.path.splitext(inpath)[0] + divider + suffix + '.pdf'

    @staticmethod
    def _require_output_files(paths, task_id=None):
        paths = list(paths or [])
        missing = [
            os.path.basename(path) for path in paths
            if not os.path.isfile(path) or os.path.getsize(path) == 0
        ]
        if missing or not paths:
            detail = '、'.join(missing) or 'PDF'
            tail = engine_tail_for_error(5, task_id=task_id)
            message = f"翻译结果不完整。缺少文件：{detail}。请先查看 Server 中的引擎日志。"
            if tail:
                message += f"\n\n[引擎错误]\n{tail}"
            raise RuntimeError(message)
        for path in paths:
            if Path(path).suffix.lower() == '.pdf' and not _readable_pdf(path):
                raise RuntimeError(f'翻译结果损坏或不完整，无法读取 PDF：{os.path.basename(path)}。')
        return paths

    def translate_pdf(self, input_path, config, task_id=None):
        with config.runtime_config_file(config_path[pdf2zh]) as runtime_config:
            result = run_legacy(
                input_path, config, task_id, args=self._args,
                manager=self.env_manager if self._args.enable_venv else None,
                job_output=getattr(config, 'output_dir', output_folder),
                runtime_config=runtime_config, runner=execute_with_progress,
            )
            existing = self._require_output_files([result.mono, result.dual], task_id)
            if result.trans_first is not None:
                config.dual_source_trans_first = result.trans_first
            return existing

    def translate_pdf_next(self, input_path, config, task_id=None, *, plan=None, report=True):
        if getattr(self, 'warmup', None):
            self.warmup.wait_for_startup(task_id)
        try:
            result = run_next(
                input_path, config, plan or plan_outputs(config), task_id, args=self._args,
                manager=self.env_manager if self._args.enable_venv else None,
                job_output=config.output_dir, config_file=config_path[pdf2zh_next], report=report,
            )
        finally:
            if lease := getattr(config, 'pool_lease', None):
                task_manager.record_pool_usage(task_id, lease.snapshot())
        paths = [path for path in (result.mono, result.dual) if path]
        self._require_output_files(paths, task_id)
        if result.dual:
            config.dual_source_trans_first = config.trans_first or config.enhance_compatibility
        if getattr(config, 'job_files', None):
            config.job_files.allow_recovery(paths)
        return result

    def run(self, host, port, debug=False):
        print(f"🌐 Server将启动在: http://{host}:{port}")
        print(f"📊 翻译进度监控页面: http://localhost:{port}/")
        print(f"💡 健康检查端点: http://localhost:{port}/health")
        write_port_discovery(port, host=host, version=__version__)
        if self.warmup:
            self.warmup.start()
        try:
            with self.account_pools.publish_client_token() if self.account_pools else nullcontext():
                self.app.run(
                    host=host, port=port, debug=debug, threaded=True,
                    use_reloader=False, request_handler=_QuietAccessHandler,
                )
        finally:
            clear_port_discovery()
            if self.warmup:
                self.warmup.close()
            self.wenyi.close()

def prepare_path():
    os.makedirs(output_folder, exist_ok=True)
    # Never overwrite an existing user config with the .example template.
    # Migration only adds missing defaults; user/custom values always win.
    prepare_config_files(config_path)

# ================================================================================
# ######################### 主程序入口 ############################
# ================================================================================

def str2bool(v):
    if isinstance(v, bool):
        return v
    if v.lower() in ('yes', 'true', 't', '1', 'y'):
        return True
    elif v.lower() in ('no', 'false', 'f', '0', 'n'):
        return False
    else:
        raise argparse.ArgumentTypeError('Boolean value expected.')

if __name__ == '__main__':
    pool_key_resolver = take_pool_keys(os.environ)
    parser = argparse.ArgumentParser()
    parser.add_argument('--host', type=str, default='127.0.0.1', help='Server bind host; use 0.0.0.0 only when remote access is intentionally required')
    parser.add_argument('--reuse-running', action='store_true', help='本机启动器仅复用同版本的 PDF2zh 服务')
    parser.add_argument('--port', type=int, help='Port to run the server on')
    parser.add_argument('--prepare-next', action='store_true', help='服务启动时自动准备 Next 翻译环境和资源')

    parser.add_argument('--enable_venv', type=str2bool, default=enable_venv, help='脚本自动开启虚拟环境')
    parser.add_argument('--env_tool', choices=['auto', 'uv', 'conda'], default=default_env_tool, help='环境管理工具；auto 会沿用已有 uv/conda，新环境优先 uv')
    parser.add_argument('--update-mode', choices=['notify', 'prompt', 'off'], default='prompt', help='更新策略：notify 仅通知；prompt 询问；off 不检查。无交互终端不询问')
    parser.add_argument('--check_update', type=str2bool, default=True, help='启动时检查更新')
    parser.add_argument('--update_source', choices=['github-only', 'github', 'gitee'], default='github-only', help='默认只检查本项目 GitHub；github 或 gitee 可启用双源回退')
    parser.add_argument('--debug', type=str2bool, default=False, help='Enable debug mode')
    parser.add_argument('--enable_winexe', type=str2bool, default=False, help='使用pdf2zh_next Windows可执行文件运行脚本, 仅限Windows系统')
    parser.add_argument('--enable_mirror', type=str2bool, default=True, help='启用下载镜像加速, 仅限中国大陆用户')
    parser.add_argument('--mirror_source', type=str, default='https://mirrors.ustc.edu.cn/pypi/simple', help='自定义您的PyPI镜像源, 仅限中国大陆用户')
    parser.add_argument('--winexe_path', type=str, default='./pdf2zh-v2.6.3-BabelDOC-v0.5.7-win64/pdf2zh/pdf2zh.exe', help='Windows可执行文件的路径')
    parser.add_argument('--winexe_attach_console', type=str2bool, default=True, help='Winexe模式是否尝试附着父控制台显示实时日志 (默认True)')
    parser.add_argument('--skip_install', type=str2bool, default=False, help='跳过虚拟环境中的安装')
    parser.add_argument('--wenyi-python', default=None, help='Python with wenyi-cli installed; bypass the dedicated environment and use an external bridge')
    parser.add_argument('--wenyi-data-dir', default=None, help='Persistent plugin Wenyi data root (or ZOTERO_WENYI_DATA_DIR)')
    parser.add_argument('--wenyi-cache-dir', default=None, help='Managed bridge asset cache (default: <Wenyi data root>/cache; or ZOTERO_WENYI_CACHE_DIR)')
    parser.add_argument('--wenyi-bridge-url', default=None, help='Use an external bridge instead of starting one in the Wenyi environment')
    parser.add_argument('--wenyi-timeout', type=float, default=10800, help='Wenyi process timeout in seconds')
    parser.add_argument('--max-concurrent-jobs', '--max_concurrent_jobs', type=int, default=None, help='同时运行的翻译任务数，默认 1')
    parser.add_argument('--max-pending-jobs', type=int, default=4, help='允许等待的翻译任务数，默认 4')
    parser.add_argument('--max-upload-mib', type=int, default=256, help='上传请求体上限（MiB，含 Base64 开销），默认 256')
    parser.add_argument('--log-level', type=str.upper, choices=['DEBUG', 'INFO', 'WARNING', 'ERROR'], default='INFO')
    parser.add_argument('--log-file', default=None)
    args = parser.parse_args()
    explicit_port = args.port is not None
    if args.max_concurrent_jobs is None:
        args.max_concurrent_jobs = load_server_prefs(config_folder).get('max_concurrent_jobs', 1)
    try:
        clamp_max_concurrent_jobs(args.max_concurrent_jobs)
    except ValueError as exc:
        parser.error(str(exc))
    install_log_tee(os.path.join(root_path, 'logs'))
    setup_logging(log_dir=os.path.join(root_path, 'logs'), level=args.log_level,
                  log_file=args.log_file, enable_file=bool(args.log_file))
    if args.max_pending_jobs < 0 or args.max_upload_mib < 1:
        parser.error('并发数和上传上限必须大于零，等待任务数不能小于零。')
    if args.port is None:
        args.port = PORT
        port_file = Path(root_path) / 'launcher-port.txt'
        if args.reuse_running and port_file.is_file():
            try:
                explicit_port = True
                args.port = int(port_file.read_text(encoding='utf-8-sig').strip())
                if not 1 <= args.port <= 65535:
                    raise ValueError
            except (OSError, ValueError):
                parser.error('请检查 launcher-port.txt 是否可读，并在其中填写一个 1 到 65535 的端口号。')
    # 2. 打印提示信息
    print(f"\nZotero PDF2zh (YK) Server {__version__}")
    print("安装与使用  https://github.com/yankang104/zotero-pdf2zh#readme")
    print("问题反馈    https://github.com/yankang104/zotero-pdf2zh/issues")
    print("请提供版本、复现步骤和脱敏后的首条错误。请勿公开密钥、完整日志、配置或私人文献。")
    print("翻译期间请保持此窗口开启。\n")

    # 3. 打印启动参数
    if args.debug:
        print("🚀 启动参数:", args, "\n")
    print("🏠 当前版本: ", __version__)
    print("🏠 当前路径: ", root_path, "\n")

    # 4. 环境检查（端口、目录权限、Python版本、虚拟环境）
    print("🔍 开始环境检查...")
    all_checks_passed = True

    # 4.1 端口检查
    print("\n--- 网络端口检查 ---")
    port = args.port
    port_action, resolved_port, existing_version = resolve_server_port(
        port,
        explicit_port=explicit_port,
        reuse_running=bool(args.reuse_running),
        reuse_version=__version__,
        host=args.host,
        probe_fn=local_server_version,
    )
    if port_action == 'reuse':
        print(f"同版本 YK Server {existing_version} 已在 http://127.0.0.1:{resolved_port} 运行。请在 Zotero 中使用这个地址。")
        sys.exit(0)
    elif port_action == 'bind':
        print(f"✅ 端口 {resolved_port} 可用")
    elif port_action in ('fallback', 'ephemeral'):
        args.port = resolved_port
        print(f"⚠️ 默认端口 {port} 已被其他程序占用，已自动切换至空闲端口 {args.port}。")
        if pool_configured(config_folder, args.host):
            print(f"账号池不会自动同步端口，请在 Zotero 设置中填写 http://127.0.0.1:{args.port}。")
        else:
            print(f"使用默认地址的 YK 插件会自动查找本机服务。若连接失败，请在设置中填写 http://127.0.0.1:{args.port}。")
    else:
        if args.reuse_running:
            print(f"端口 {port} 已被占用，没有可复用的 {__version__} 服务。请改用空闲端口并在 Zotero 中同步地址。")
            sys.exit(1)
        print(f"❌ 端口 {port} 已被占用！")
        print("\n💡 解决方案:")
        print("   1. 不指定 --port 启动即可自动切换空闲端口（推荐）")
        print("   2. 或指定其他端口启动: python server.py --port XXXX")
        print(f"   3. 或停止占用端口 {port} 的其他程序")
        all_checks_passed = False

    # 4.2 目录权限检查
    print("\n--- 目录权限检查 ---")
    required_dirs = [
        ('translated', '翻译输出目录'),
        ('config', '配置文件目录')
    ]

    for dir_name, description in required_dirs:
        dir_path = os.path.join(root_path, dir_name)
        if not os.path.exists(dir_path):
            print(f"⚠️  {description} ({dir_name}) 不存在，尝试创建...")
            try:
                os.makedirs(dir_path, exist_ok=True)
                print(f"✅ {description} 创建成功: {dir_path}")
            except Exception as e:
                print(f"❌ 无法创建 {description}: {e}")
                print(f"\n💡 解决方案:")
                print(f"   1. 手动创建 {dir_name} 文件夹")
                print(f"   2. 检查当前用户是否有创建目录的权限")
                print(f"   3. 尝试以管理员身份运行（Windows: 右键'以管理员身份运行'）")
                all_checks_passed = False
        else:
            # 检查写入权限
            if not os.access(dir_path, os.W_OK):
                print(f"❌ {description} ({dir_name}) 没有写入权限！")
                print(f"\n💡 解决方案:")
                print(f"   1. 检查 {dir_name} 文件夹的权限设置")
                print(f"   2. 在Windows中: 右键文件夹 -> 属性 -> 安全 -> 编辑权限")
                print(f"   3. 在Linux/Mac中: chmod 755 {dir_path}")
                all_checks_passed = False
            else:
                print(f"✅ {description} ({dir_name}) 权限正常")

    # 4.3 Python版本检查
    print("\n--- Python环境检查 ---")
    print(f"🐍 Python解释器: {sys.executable}")
    print(f"🐍 Python版本: {sys.version}")
    major, minor = sys.version_info[:2]
    if major < 3 or (major == 3 and minor < 8):
        print(f"❌ Python版本过低！需要 Python 3.8 或更高版本")
        print(f"💡 解决方案:")
        print(f"   1. 安装 Python 3.8 或更高版本")
        print(f"   2. 从 python.org 下载最新版 Python")
        all_checks_passed = False
    else:
        print(f"✅ Python版本符合要求")

    # 4.4 虚拟环境检查
    if args.enable_venv:
        print("\n--- 虚拟环境检查 ---")
        print(f"🔧 环境管理模式: {args.env_tool}")
        if args.env_tool == 'auto':
            print("💡 auto: 优先沿用已有 uv/conda；没有已有环境时优先创建 uv。")

        found = []
        for engine_name in venv_name:
            existing = find_existing_environment(engine_name, args.env_tool)
            if existing:
                tool, env_dir, python_path = existing
                found.append(engine_name)
                print(f"✅ {engine_name}: {tool} -> {env_dir}")
                try:
                    versions = read_versions(python_path, engine_name)
                    printed = format_versions(versions)
                    if printed:
                        print(f"   📦 {printed}")
                    if engine_name == pdf2zh_next and not pdf2zh_next_meets_minimum(
                        versions.get("pdf2zh-next")
                    ):
                        print(
                            "   ⚠️ pdf2zh_next 低于 2.9.0，DeepSeek V4 思考控制可能不可用。"
                        )
                except Exception as exc:
                    print(f"   ⚠️ 无法读取包版本: {exc}")
            elif engine_name == pdf2zh_next and args.prepare_next and not args.skip_install:
                print("ℹ️ pdf2zh_next: 将在本次启动时自动下载引擎、字体和版面模型。")
            else:
                print(f"ℹ️ {engine_name}: 暂无托管环境，首次使用时将自动创建。")
        if not found and not args.prepare_next:
            print("💡 尚未创建翻译环境；Server 本身可以先正常启动。")

    # 检查总结
    print("\n" + "="*60)
    if all_checks_passed:
        print("✅ 所有检查通过！Server准备启动...")
    else:
        print("❌ 部分检查未通过，可能影响Server正常运行")
        print("\n⚠️  您可以选择:")
        print("   1. 根据上述提示修复问题后重新启动")
        print("   2. 忽略警告继续运行（可能遇到错误）")

        if not sys.stdin or not sys.stdin.isatty():
            parser.error('非交互启动检查未通过，请修复以上问题后重试。')
        try:
            user_input = input("\n是否继续启动？(y/n): ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            parser.error('已取消启动。')
        if user_input != 'y':
            print("👋 已取消启动，请修复问题后重试")
            sys.exit(0)

    print("="*60 + "\n")
    print("💡 请保持此窗口开启，翻译期间请勿关闭\n")

    # 5. 拉取仓库通知（失败则跳过，不影响启动）
    if update_mode() != 'off':
        try:
            fetch_and_show_notices(__version__, args.update_source)
        except Exception:
            pass

    # 6. 启动时自动检查 Server 源码更新
    if update_mode() != 'off':
        print("🔍 开始检查 Server 更新...")
        update_info = check_for_updates(__version__, args.update_source)
        if update_info:
            local_v, remote_v = update_info
            print(f"🎉 发现新版本！当前版本: {local_v}, 最新版本: {remote_v}")
            if source_update_requested():
                perform_update_optimized(root_path, __version__, expected_version=remote_v, update_source=args.update_source)
            else:
                print("👌 继续使用当前 Server 版本。")

    # 7. 配置迁移 + 正常启动。VirtualEnvManager 会在这里对已有用户
    #    每个 Server 版本最多询问一次是否安全更新翻译环境。
    prepare_path()
    translator = PDFTranslator(args, pool_key_resolver=pool_key_resolver)
    del pool_key_resolver
    translator.run(args.host, args.port, debug=args.debug)
