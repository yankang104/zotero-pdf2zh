import codecs
import errno
from datetime import datetime
from utils.logging_setup import redact_command
from utils.log_tee import sanitize_log_text
import collections
import os
import re
import select
import signal
import subprocess
import sys
import threading

from utils.config import CUSTOM_API_PROTOCOLS
from utils.deepseek_thinking import _invocation_prefix, prepare_deepseek_runtime_command
from utils.environment_lifecycle import (
    NATIVE_API_PROTOCOL_FLAG,
    NEXT_POLICY_RUNNER,
    NativeApiCapability,
    managed_python_env,
    probe_native_api_runtime,
    supports_llm_failover,
    supports_account_pool,
    supports_llm_rpm,
    supports_translation_report,
)
from utils.table_runtime import prepare_table_runtime_command
from utils.task_manager import task_manager
# 引擎输出的尾部行缓冲: 错误分类和无产物诊断的数据源。
# 引擎输出本身仍完整直写终端, 这里只保留最后若干行供程序化读取。
# 按任务隔离: 不同引擎的任务可并发执行, 全局缓冲会把别的任务的
# 进度行混进本任务的错误解读, 因此以 task_id 为键各存一份。
_ENGINE_TAILS: dict = {}
_TASK_LOGS = collections.OrderedDict()
_ENGINE_TAIL_LOCK = threading.Lock()
_TAIL_MAX_LINES = 120
_REPLACE_COMPATIBLE_CONFIG_FLAG = "--zotero-replace-openai-compatible-config"
_COMPATIBLE_ENV_PREFIX = "PDF2ZH_OPENAI_COMPATIBLE_"
_COMPATIBLE_PROTOCOL_ENV = _COMPATIBLE_ENV_PREFIX + "API_PROTOCOL"


def _native_api_invocation_prefix(command):
    if command[1:3] == ["-u", str(NEXT_POLICY_RUNNER)]:
        # Optional job policies do not change the API protocol option.
        return [*command[:3], "none"]
    return _invocation_prefix(command)


def _llm_runtime(args, env_manager=None):
    """Report protocols supported by the existing selected runtime."""
    env = os.environ.copy()
    command = ["pdf2zh_next"]
    cwd = None
    winexe = getattr(args, "winexe_path", None)
    if getattr(args, "enable_winexe", False) and winexe and os.path.exists(winexe):
        command = [os.path.abspath(winexe)]
        cwd = os.path.dirname(command[0])
    else:
        if getattr(args, "enable_venv", False):
            runtime = env_manager.get_existing_command_and_env(command) if env_manager else None
            if runtime is None:
                return None
            command, env = runtime
        elif env.get("ZOTERO_PDF2ZH_DELEGATED_NEXT") == "1":
            return None
        try:
            command = prepare_table_runtime_command(command)
        except (OSError, ValueError):
            return None

    return _native_api_invocation_prefix(command), env, cwd


def pool_runtime_available(args, env_manager=None):
    runtime = _llm_runtime(args, env_manager)
    return bool(runtime and runtime[2] is None and supports_account_pool(*runtime[:2]))


def llm_features_for_runtime(args, env_manager=None) -> tuple[bool, bool]:
    runtime = _llm_runtime(args, env_manager)
    if not runtime or runtime[2] is not None:
        return False, False
    prefix, env, _ = runtime
    return supports_llm_failover(prefix, env), supports_llm_rpm(prefix, env)


def llm_api_protocols_for_runtime(args, env_manager=None) -> list[str]:
    runtime = _llm_runtime(args, env_manager)
    if not runtime:
        return ['openai-compatible']
    prefix, env, cwd = runtime

    capability = probe_native_api_runtime(prefix, env, cwd=cwd)
    if capability is NativeApiCapability.SUPPORTED:
        return list(CUSTOM_API_PROTOCOLS)
    return ["openai-compatible"]


def prepare_llm_api_runtime(command, env, *, cwd=None, replace_api_config=False):
    """Scope the compatible adapter settings and check the selected launcher."""
    if "--openaicompatible" not in command:
        return

    native = NATIVE_API_PROTOCOL_FLAG in command
    # Next gives environment settings priority over the job TOML and normalizes
    # both case and hyphens. Legacy requests still use ambient adapter defaults.
    for key in tuple(env):
        name = key.replace("-", "_").upper()
        if name == _COMPATIBLE_PROTOCOL_ENV or (
            (replace_api_config or native) and name.startswith(_COMPATIBLE_ENV_PREFIX)
        ):
            del env[key]
    # The native CLI flag takes precedence. Older Next builds ignore this env field.
    env[_COMPATIBLE_PROTOCOL_ENV] = "openai-compatible"
    if not native:
        return

    capability = probe_native_api_runtime(_native_api_invocation_prefix(command), env, cwd=cwd)
    if capability is NativeApiCapability.PROBE_FAILED:
        raise ValueError(
            "无法验证当前 pdf2zh_next 的 API 协议支持。请确认所选翻译引擎可以正常启动后重试。"
        )
    if capability is NativeApiCapability.UNSUPPORTED:
        raise ValueError(
            "当前 pdf2zh_next 运行时不支持所选 API 协议。"
            "请使用支持 --openai-compatible-api-protocol 的配套引擎，或选择 Chat Completions。"
        )


def _record_engine_text(text, task_id=None):
    if not task_id:
        return
    for line in str(text or '').splitlines():
        line = sanitize_log_text(_clean_engine_line(line))
        if not line:
            continue
        with _ENGINE_TAIL_LOCK:
            tail = _ENGINE_TAILS.get(task_id)
            if tail is None:
                tail = collections.deque(maxlen=_TAIL_MAX_LINES)
                _ENGINE_TAILS[task_id] = tail
            tail.append(line)
            _append_log_line(task_id, line)


def _append_log_line(task_id, line):
    lines = _TASK_LOGS.get(task_id)
    if lines is None:
        lines = collections.deque(maxlen=160)
        _TASK_LOGS[task_id] = lines
        if len(_TASK_LOGS) > 200:
            _TASK_LOGS.popitem(last=False)
    lines.append(f"[{datetime.now():%H:%M:%S}] {line}")


def append_task_log(task_id, text):
    with _ENGINE_TAIL_LOCK:
        for line in text.splitlines():
            _append_log_line(task_id, sanitize_log_text(line))


def get_task_log_lines(task_id, max_lines=160):
    with _ENGINE_TAIL_LOCK:
        return list(_TASK_LOGS.get(task_id, ()))[-max_lines:]


def recent_engine_output(n=40, task_id=None):
    """指定任务引擎输出的尾部行, 供错误解读与诊断。"""
    with _ENGINE_TAIL_LOCK:
        items = list(_ENGINE_TAILS.get(task_id) or ())
    return '\n'.join(items[-n:])


def clear_engine_tail(task_id):
    """任务结束后释放尾部缓冲, 防止字典随任务数无限增长。"""
    if not task_id:
        return
    with _ENGINE_TAIL_LOCK:
        _ENGINE_TAILS.pop(task_id, None)


# rich 的 ANSI 颜色/超链接/光标控制序列, 展示给用户前要清除。
_ANSI_CSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_DIAGNOSTIC_RE = re.compile(r"error|traceback|exception|warning", re.IGNORECASE)


_OSC_LEFTOVER_RE = re.compile(r"\]?8;;[^ ]*")


def _clean_engine_line(line: str) -> str:
    line = _ANSI_OSC_RE.sub("", line)
    line = _ANSI_CSI_RE.sub("", line)
    line = _CONTROL_RE.sub("", line)
    line = _OSC_LEFTOVER_RE.sub("", line)
    return " ".join(line.split()).strip()


def engine_tail_for_error(max_lines: int = 5, task_id=None) -> str:
    """给用户看的引擎尾部: 只保留真正的错误行, 去掉进度条与转义码。"""
    with _ENGINE_TAIL_LOCK:
        items = list(_ENGINE_TAILS.get(task_id) or ())
    picked = []
    for cleaned in reversed(items):
        if len(picked) >= max_lines:
            break
        lower = cleaned.lower()
        is_progress = ("━" in cleaned or "█" in cleaned) and "error" not in lower
        if is_progress:
            continue
        if _DIAGNOSTIC_RE.search(cleaned):
            picked.append(cleaned[:240])
    return "\n".join(reversed(picked))


# 增强表格降级标记(table_runner 子进程), 同样翻译成任务消息。
_TABLE_SKIP_MARKER_RE = re.compile(r"\[ZOTERO:TABLE-SKIP\] native")

# Match lines like: "translate ... 10/100"
# MAIN_PROGRESS_RE = re.compile(r"\btranslate\b[^\r\n]*?(\d+)/(\d+)\b", re.IGNORECASE)

# pdf2zh_next
# 核心修改：在 translate 和 分数 之间，严禁出现英文字母 (a-z) 和括号
# 这样就能完美避开类似 "Translate Paragraphs (1/1)" 这种子任务。
MAIN_PROGRESS_RE = re.compile(
    r"\btranslate\s+[^a-z\(\)\r\n]*?(\d+)/(\d+)\b", 
    re.IGNORECASE
)

# Match step-like lines where only status message should be updated
STEP_PROGRESS_RE = re.compile(r"(.+?)\(\d+/\d+\)\s+.*?(\d+)/(\d+)")

# Legacy pdf2zh (1.x) progress format
LEGACY_PROGRESS_RE = re.compile(r"(?:translate|Running|Parse).*?(\d+)/(\d+)", re.IGNORECASE)

# Strip ANSI sequences before regex matching
ANSI_ESCAPE = re.compile(r"(?:\x1B[@-_]|[\x80-\x9F])[0-?]*[ -/]*[@-~]")


# 🌟 新增：专门针对 pdf2zh (tqdm) 进度条的精准捕获！
# 特征：匹配竖线 "|" 加上 " 3/17 [" 这样的格式
PDF2ZH_TQDM_RE = re.compile(r"\|\s*(\d+)/(\d+)\s+\[")

def _windows_visible_console_size():
    """Visible window size, not the (often much wider) screen buffer."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class COORD(ctypes.Structure):
            _fields_ = [("X", wintypes.SHORT), ("Y", wintypes.SHORT)]

        class SMALL_RECT(ctypes.Structure):
            _fields_ = [
                ("Left", wintypes.SHORT),
                ("Top", wintypes.SHORT),
                ("Right", wintypes.SHORT),
                ("Bottom", wintypes.SHORT),
            ]

        class CONSOLE_SCREEN_BUFFER_INFO(ctypes.Structure):
            _fields_ = [
                ("dwSize", COORD),
                ("dwCursorPosition", COORD),
                ("wAttributes", wintypes.WORD),
                ("srWindow", SMALL_RECT),
                ("dwMaximumWindowSize", COORD),
            ]

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetStdHandle(-11)
        if handle in (None, 0, ctypes.c_void_p(-1).value):
            return None
        csbi = CONSOLE_SCREEN_BUFFER_INFO()
        if not kernel32.GetConsoleScreenBufferInfo(handle, ctypes.byref(csbi)):
            return None
        win = csbi.srWindow
        width = int(win.Right - win.Left + 1)
        height = int(win.Bottom - win.Top + 1)
        if width > 0 and height > 0:
            return width, height
    except Exception:
        return None
    return None


def _detect_terminal_size(default_cols=80, default_rows=24):
    """Size of the terminal the user actually sees."""
    cols, rows = default_cols, default_rows
    visible = _windows_visible_console_size()
    if visible:
        cols, rows = visible
    else:
        try:
            size = os.get_terminal_size()
            if size.columns > 0:
                cols = size.columns
            if size.lines > 0:
                rows = size.lines
        except (OSError, ValueError, AttributeError):
            pass
    return max(40, int(cols)), max(10, int(rows))


def _apply_terminal_size_env(env, cols, rows):
    env["COLUMNS"] = str(cols)
    env["LINES"] = str(rows)


def _child_terminal_size(cols, rows):
    # POSIX terminals wrap when a line uses every column. rich then emits
    # another update with \r, which only returns to the wrapped line, so
    # `translate` appears to reprint. Draw one column narrower than the
    # parent tty so in-place updates stay on one row.
    return max(40, int(cols) - 1), max(10, int(rows))


def _engine_lines(chunks, *, echo=None):
    """Decode a child stream once. Log only complete lines, including the final fragment."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    pending = ""
    for data in chunks:
        text = decoder.decode(data)
        if echo is not None:
            echo.write(text)
            echo.flush()
        *lines, pending = re.split(r"[\r\n]+", pending + text)
        yield from lines
    tail = pending + decoder.decode(b"", final=True)
    if tail:
        yield tail


def _consume_pty_output(chunks, task_id):
    for line in _engine_lines(chunks, echo=sys.stdout):
        _parse_progress(line, task_id)
        _record_engine_text(line, task_id)


def scope_next_environment(env):
    # Request-owned settings must win over inherited PDF2ZH_* preferences.
    fields = {
        "QPS", "RPM", "POOL_MAX_WORKERS", "SAVE_AUTO_EXTRACTED_GLOSSARY",
        "NO_AUTO_EXTRACT_GLOSSARY", "TRANSLATE_TABLE_TEXT", "NO_MONO", "NO_DUAL",
        "DUAL_TRANSLATE_FIRST", "USE_ALTERNATING_PAGES_DUAL", "TRANSLATION_REPORT", "LLM_FAILOVER_FILE",
    }
    for key in tuple(env):
        name = key.replace("-", "_").upper()
        if name.startswith("PDF2ZH_") and name[7:] in fields:
            del env[key]


_POOL_ENV = frozenset("""
    PATH PATHEXT SYSTEMROOT WINDIR COMSPEC SYSTEMDRIVE PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS
    TEMP TMP TMPDIR HOME USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA
    PROGRAMFILES PROGRAMFILES(X86) COMMONPROGRAMFILES USERNAME USER LANG LANGUAGE LC_ALL LC_CTYPE TZ
    VIRTUAL_ENV PYTHONPATH PYTHONUTF8 PYTHONIOENCODING PYTHONUNBUFFERED PYTHONDONTWRITEBYTECODE
    PYTHONNOUSERSITE LD_LIBRARY_PATH DYLD_LIBRARY_PATH XDG_CACHE_HOME HF_HOME OMP_NUM_THREADS
    OPENBLAS_NUM_THREADS MKL_NUM_THREADS FORCE_COLOR FORCE_TERMINAL TERM COLUMNS LINES
""".split())


def clean_job_environment(parent, extra, *, pooled=False):
    env = {k: v for k, v in parent.items() if (not pooled or k.upper() in _POOL_ENV)
           and not k.upper().startswith('ZOTERO_POOL_KEY_') and k.upper() not in {
               'ZOTERO_PDF2ZH_JOB_DIR', 'ZOTERO_PDF2ZH_LAYOUT_LOCK', 'ZOTERO_PDF2ZH_LAYOUT_SLOTS',
               'ZOTERO_PDF2ZH_LAYOUT_CACHE', 'ZOTERO_PDF2ZH_LAYOUT_STATE'}}
    env.update(extra or {})
    if pooled:
        env['NO_PROXY'] = '127.0.0.1,localhost,::1'
    return env


def execute_with_progress(
    cmd, task_id, args, env_manager, extra_env=None, *, replace_api_config=False,
    translation_report=None, requires_rpm=False,
):
    """Execute translation command and update task progress in real time."""
    final_cmd = cmd
    final_env = os.environ.copy()
    final_env["PYTHONUNBUFFERED"] = "1"
    final_env["FORCE_COLOR"] = "1"
    final_env["FORCE_TERMINAL"] = "1"
    final_env.pop("NO_COLOR", None)
    final_env["TERM"] = "xterm-256color"

    cols, rows = _detect_terminal_size()
    child_cols, child_rows = _child_terminal_size(cols, rows)
    _apply_terminal_size_env(final_env, child_cols, child_rows)

    if args.enable_venv and env_manager:
        venv_cmd, venv_env = env_manager.get_command_and_env(cmd)
        final_cmd = venv_cmd
        final_env.update(venv_env)
        final_env = managed_python_env(final_env)
        # venv env is copied from os.environ and would undo COLUMNS/LINES.
        _apply_terminal_size_env(final_env, child_cols, child_rows)

    pooled = '--pool-task-id' in cmd
    delegated_next = final_env.get('ZOTERO_PDF2ZH_DELEGATED_NEXT') == '1'
    final_env = clean_job_environment(final_env, extra_env, pooled=pooled)

    # DeepSeek V4 is special: the plugin stores the user's choice in generic
    # extraData, while pdf2zh_next 2.9+ exposes that choice as explicit CLI
    # flags. Validate the exact runtime that will be executed, then add those
    # flags before any translation/API request begins.
    delegated = (
        not args.enable_venv and cmd[0] == "pdf2zh_next"
        and delegated_next
    )
    if cmd[0] == "pdf2zh_next":
        scope_next_environment(final_env)
    report_requested = False
    if delegated and pooled:
        raise ValueError('账号池需要配套的本地 Next Python 引擎。')
    if delegated and requires_rpm:
        raise ValueError('当前外部引擎无法验证 RPM 限流能力，请使用配套的 Next Python 引擎。')
    if delegated and '--llm-failover-file' in final_cmd:
        raise ValueError('当前外部引擎无法验证自动切换能力，请使用配套的 Next Python 引擎。')
    if delegated:
        if replace_api_config and "--openaicompatible" in final_cmd:
            final_cmd = [*final_cmd, _REPLACE_COMPATIBLE_CONFIG_FLAG]
    else:
        final_cmd = prepare_deepseek_runtime_command(final_cmd, final_env)
        final_cmd = prepare_table_runtime_command(final_cmd)
        if pooled and not supports_account_pool(_native_api_invocation_prefix(final_cmd), final_env):
            raise ValueError('账号池需要配套的 Next 和 BabelDOC 版本。')
        if requires_rpm and not supports_llm_rpm(_native_api_invocation_prefix(final_cmd), final_env):
            raise ValueError('当前引擎不支持 RPM 限流，请升级配套的 Next 引擎。')
        if '--llm-failover-file' in final_cmd:
            if not supports_llm_failover(_native_api_invocation_prefix(final_cmd), final_env):
                raise ValueError('当前引擎不支持自动切换，请升级配套的 Next 引擎。')
            for key in ('OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'AZURE_OPENAI_AD_TOKEN'):
                final_env.pop(key, None)
        prepare_llm_api_runtime(final_cmd, final_env, replace_api_config=replace_api_config)
        if translation_report is not None:
            report_requested = supports_translation_report(_native_api_invocation_prefix(final_cmd), final_env)
            if report_requested:
                final_cmd.extend(["--translation-report", str(translation_report)])

    print(f"[execute_with_progress] {redact_command(final_cmd)}\n")

    if sys.platform != "win32":
        _execute_with_pty(final_cmd, final_env, task_id, child_cols, child_rows)
    else:
        standby = vars(env_manager).get('next_standby') if args.enable_venv and env_manager else None
        if standby is not None and cmd[0] == 'pdf2zh_next':
            try:
                _execute_with_pipes(final_cmd, final_env, task_id, standby=standby)
            finally:
                standby.refill()
        else:
            _execute_with_pipes(final_cmd, final_env, task_id)
    return report_requested


_ASSET_DOWNLOAD_RE = re.compile(
    r"(?:\bdownload(?:ing)?\b.*?(?:assets?|models?|fonts?|weights?|\.onnx|\.ttf|\.otf|huggingface|hf_hub))"
    r"|(?:\bfetching\s+\d+\s+files\b)"
    r"|(?:huggingface\.co|\.onnx\b|NotoSans|SourceHan|GoNoto)",
    re.IGNORECASE,
)
_GLOSSARY_EXTRACT_RE = re.compile(
    r"(?:auto[-\s_]?extract(?:ing)?\s+glossary|extract\s+glossary)",
    re.IGNORECASE,
)


def _parse_progress(text, task_id, *, update_task=None):
    """Update the current task and identify progress renders in subprocess output."""
    if task_id is None:
        return False

    report = update_task or task_manager.update_task
    clean = ANSI_ESCAPE.sub("", text)
    if _TABLE_SKIP_MARKER_RE.search(clean):
        message = "增强表格未生效：当前 BabelDOC 版本未验证，本次按原生表格翻译"
        task = task_manager.get_task(task_id) or {}
        warnings = [w for w in (task.get("warnings") or []) if w != message]
        warnings.append(message)
        report(task_id, {"status": "running", "message": message, "warnings": warnings})
        return False

    if _ASSET_DOWNLOAD_RE.search(clean) and not (task_manager.get_task(task_id) or {}).get("progress"):
        report(task_id, {"status": "running", "message": "首次运行：正在下载字体与排版模型资源，请稍候..."})
        return True
    if _GLOSSARY_EXTRACT_RE.search(clean):
        report(task_id, {"status": "running", "message": "正在自动提取全文术语表..."})
        return True

    match = MAIN_PROGRESS_RE.search(clean)
    if match:
        curr, total = int(match.group(1)), int(match.group(2))
        if total > 0:
            report(task_id, {
                "progress": int(curr / total * 100),
                "status": "running",
                "message": f"translate {curr}/{total}",
            })
        return True

    match = STEP_PROGRESS_RE.search(clean)
    if match:
        report(task_id, {"status": "running", "message": match.group(1).strip()})
        return True

    tqdm_matches = PDF2ZH_TQDM_RE.findall(clean)
    if tqdm_matches:
        curr, total = map(int, tqdm_matches[-1])
        if total > 0:
            report(task_id, {
                "progress": int(curr / total * 100),
                "status": "running",
                "message": f"translate {curr}/{total}",
            })
            return True

    match = LEGACY_PROGRESS_RE.search(clean)
    if match:
        curr, total = int(match.group(1)), int(match.group(2))
        if total > 0:
            report(task_id, {"progress": int(curr / total * 100), "status": "running"})
        return True
    return False


def _check_cancelled(task_id):
    if task_id and (task_manager.get_task(task_id) or {}).get('state') == 'cancelling':
        raise RuntimeError('翻译已取消。')


def _register_engine(task_id, process):
    def stop():
        if process.poll() is not None:
            return
        if os.name == 'nt':
            # A launcher may have started a Python worker and a process pool.
            # Scope termination to this task's live child, never an image name.
            subprocess.run(['taskkill.exe', '/PID', str(process.pid), '/T', '/F'],
                           creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True,
                           timeout=10, check=True)
        else:
            os.killpg(process.pid, signal.SIGKILL)

    if task_id:
        task_manager.register_stopper(task_id, stop)


def _pty_chunks(master_fd, process):
    while True:
        readable, _, _ = select.select([master_fd], [], [], 0.1)
        if not readable:
            if process.poll() is not None:
                return
            continue
        try:
            data = os.read(master_fd, 4096)
        except OSError as exc:
            if exc.errno == errno.EIO:  # Linux signals PTY slave closure with EIO.
                return
            raise
        if not data:
            return
        yield data


def _execute_with_pty(final_cmd, final_env, task_id, cols, rows):
    """macOS/Linux: run command in PTY and parse progress from stream."""
    import pty
    import termios

    _check_cancelled(task_id)
    master_fd, slave_fd = pty.openpty()
    try:
        try:
            termios.tcsetwinsize(slave_fd, (rows, cols))
            process = subprocess.Popen(
                final_cmd, stdout=slave_fd, stderr=slave_fd, env=final_env,
                bufsize=0, close_fds=True, start_new_session=True,
            )
        finally:
            os.close(slave_fd)

        try:
            _register_engine(task_id, process)
            _consume_pty_output(_pty_chunks(master_fd, process), task_id)
            return_code = process.wait()
        except BaseException:
            if process.poll() is None:
                process.kill()
                process.wait()
            raise
    finally:
        os.close(master_fd)

    _check_cancelled(task_id)
    if return_code != 0:
        raise subprocess.CalledProcessError(
            return_code, final_cmd, stderr=recent_engine_output(task_id=task_id)
        )


def _execute_with_pipes(final_cmd, final_env, task_id, *, standby=None):
    """Capture both Windows child streams for progress and terminal diagnostics."""
    # The private render needs room for Rich's longest stage names and counts.
    # Cursor updates are consumed below, so the visible window can stay narrow.
    env = {**final_env, "COLUMNS": "160", "PYTHONIOENCODING": "utf-8", "TTY_INTERACTIVE": "1"}
    _check_cancelled(task_id)
    process = standby.take(final_cmd, env) if standby is not None else None
    if process is None:
        process = subprocess.Popen(
            final_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, bufsize=0,
            start_new_session=os.name != 'nt',
        )
    finished = threading.Event()
    report_lock = threading.Lock()
    last_progress = -1
    last_message = None

    def report(current_task, update):
        nonlocal last_progress, last_message
        with report_lock:
            if finished.is_set():
                return
            if "progress" in update:
                progress = min(update["progress"], 99)
                if progress <= last_progress:
                    return
                last_progress = update["progress"] = progress
            elif update.get("message") == last_message and "warnings" not in update:
                return
            if "message" in update:
                last_message = update["message"]
            task_manager.update_task(current_task, update)

    def handle(line, stream):
        text = ANSI_ESCAPE.sub("", _ANSI_OSC_RE.sub("", line))
        if finished.is_set() or not text.strip():
            return
        if not _DIAGNOSTIC_RE.search(text) and _parse_progress(text, task_id, update_task=report):
            return
        _record_engine_text(text, task_id)
        if stream is not None:
            try:
                stream.write(text + "\n")
                stream.flush()
            except (OSError, UnicodeError, ValueError):
                pass

    def drain(pipe, stream):
        with pipe:
            for line in _engine_lines(iter(lambda: pipe.read(4096), b"")):
                handle(line, stream)

    readers = [threading.Thread(target=drain, args=(process.stdout, sys.stdout), daemon=True)]
    if process.stderr is not None:
        readers.append(threading.Thread(target=drain, args=(process.stderr, sys.stderr), daemon=True))
    for reader in readers:
        reader.start()
    try:
        _register_engine(task_id, process)
        return_code = process.wait()
    except BaseException:
        if process.poll() is None:
            process.kill()
            process.wait()
        raise
    finally:
        # A surviving descendant may still hold a copy of a pipe handle.
        for reader in readers:
            reader.join(timeout=2)
        finished.set()

    _check_cancelled(task_id)
    if return_code != 0:
        raise subprocess.CalledProcessError(
            return_code, final_cmd, stderr=recent_engine_output(task_id=task_id)
        )


def run_delegated_next():
    """Prepare policies inside the separate Docker engine environment."""
    arguments = sys.argv[1:]
    replace_api_config = _REPLACE_COMPATIBLE_CONFIG_FLAG in arguments
    command = ["pdf2zh_next", *(arg for arg in arguments if arg != _REPLACE_COMPATIBLE_CONFIG_FLAG)]
    command = prepare_deepseek_runtime_command(command, os.environ)
    command = prepare_table_runtime_command(command)
    scope_next_environment(os.environ)
    prepare_llm_api_runtime(command, os.environ, replace_api_config=replace_api_config)
    os.execvp(command[0], command)


if __name__ == "__main__":
    run_delegated_next()
