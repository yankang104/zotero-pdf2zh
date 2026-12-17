from __future__ import annotations

import ast
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from collections.abc import Mapping
from enum import Enum
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable
from zipfile import BadZipFile, ZipFile

from utils.engine_sources import NEXT_RELEASE, install_sources
from utils.update_interaction import can_prompt_for_update
from utils.package_network import print_probe_report
from utils.package_network import probe_indexes
from utils.package_network import usable_indexes


def _configure_windows_console_output() -> None:
    """Prevent diagnostic Unicode from crashing legacy Windows consoles.

    Keep the console's chosen encoding (for example GBK/CP936) and only make
    unrepresentable characters replaceable. This avoids UnicodeEncodeError
    from status symbols such as check marks without forcing UTF-8 on users.
    """
    if platform.system() != "Windows":
        return
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if not callable(reconfigure):
            continue
        try:
            reconfigure(errors="replace")
        except (OSError, ValueError, TypeError):
            pass


_configure_windows_console_output()

SERVER_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VENV_CONFIG = SERVER_ROOT / "config" / "venv.json.example"

ENGINE_ENV_NAMES = {
    "pdf2zh": "zotero-pdf2zh-venv",
    "pdf2zh_next": "zotero-pdf2zh-next-venv",
    "wenyi": "zotero-wenyi-venv",
}
PRIMARY_PACKAGES = {
    "pdf2zh": "pdf2zh",
    "pdf2zh_next": "pdf2zh-next",
    "wenyi": "wenyi-cli",
}
VERSION_PACKAGES = {
    "pdf2zh": ["pdf2zh", "BabelDOC", "PyMuPDF", "pypdf", "tencentcloud-sdk-python-tmt"],
    "pdf2zh_next": ["pdf2zh-next", "BabelDOC", "PyMuPDF", "pypdf", "bitstring"],
    "wenyi": ["wenyi-cli", "wenyi-core", "wenyi-babeldoc-bridge", "BabelDOC", "PyMuPDF"],
}
THINKING_FLAGS = (
    "--deepseek-thinking-mode",
    "--deepseek-reasoning-effort",
)
MIN_PDF2ZH_NEXT = "2.9.0"
# Tested release combination. The thinking capability minimum above remains
# separate: a healthy older runtime must not become unusable just because a
# newer release baseline is available.
PDF2ZH_NEXT_BASELINE = {
    name.replace("_", "-"): version
    for pin in NEXT_RELEASE["uv"]["packages"] if "==" in pin
    for name, version in [pin.split("==", 1)]
}
NATIVE_API_PROTOCOL_FLAG = "--openai-compatible-api-protocol"
NEXT_POLICY_RUNNER = Path(__file__).with_name("table_runner.py")


class NativeApiCapability(Enum):
    SUPPORTED = "supported"
    UNSUPPORTED = "unsupported"
    PROBE_FAILED = "probe_failed"


@dataclass(frozen=True)
class NextCapabilities:
    native_api: NativeApiCapability | None
    translation_report: bool | None
    failover: bool = False
    rpm: bool = False
    account_pool: bool = False


_FAILED_PROBE = NextCapabilities(NativeApiCapability.PROBE_FAILED, None)
_NATIVE_API_PROBES = OrderedDict()
_NATIVE_API_PROBE_LOCK = threading.Lock()
_PYTHON_LOOKUP_ENV = {
    "APPDATA", "HOME", "PATH", "PYTHONHOME", "PYTHONNOUSERSITE", "PYTHONPATH",
    "PYTHONPLATLIBDIR", "PYTHONSAFEPATH", "PYTHONUSERBASE", "USERPROFILE",
}
_NEXT_CLI_FIELD_MAPPING = 'field_name.replace("_", "-").lower()'
_FIND_NEXT_SOURCE = """
import json
import sys
from importlib.util import find_spec

if sys.argv[1] and not sys.flags.safe_path:
    sys.path[0] = sys.argv[1]
if sys.argv[2]:
    sys.path.insert(0, sys.argv[2])
spec = find_spec("pdf2zh_next")
babeldoc = find_spec("babeldoc")
print(json.dumps([spec.origin if spec else None, sys.path, babeldoc.origin if babeldoc else None]))
"""


def pdf2zh_next_matches_baseline(versions: Mapping[str, str | None]) -> bool:
    return all(
        versions.get(name) == version
        for name, version in PDF2ZH_NEXT_BASELINE.items()
    )


def managed_python_env(
    source: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Return an environment isolated from ambient Python package paths.

    Managed uv/conda runtimes must resolve packages from their own prefix. A
    machine-wide PYTHONPATH or PYTHONHOME can otherwise make a venv CLI import
    pure-Python files from the system installation while loading compiled
    extensions from somewhere else. Keep every unrelated variable (PATH,
    proxies, CUDA settings, credentials, and terminal settings) unchanged.
    """
    env = dict(os.environ if source is None else source)
    blocked = {"PYTHONHOME", "PYTHONPATH", "PYTHONNOUSERSITE"}
    for key in tuple(env):
        if key.upper() in blocked:
            env.pop(key, None)
    env["PYTHONNOUSERSITE"] = "1"
    return env


def pdf2zh_next_meets_minimum(version: str | None) -> bool:
    """Return True when the runtime satisfies the DeepSeek V4 minimum."""
    from packaging.version import InvalidVersion, Version

    try:
        installed = Version(version or "")
    except InvalidVersion:
        return False
    return not installed.is_prerelease and installed >= Version(MIN_PDF2ZH_NEXT)


def environment_python_candidates(env_dir: Path) -> tuple[Path, ...]:
    """Return supported Python locations for a managed environment.

    On Windows, uv/venv puts Python in ``Scripts\\python.exe`` while Conda
    puts it at the environment root as ``<env>\\python.exe``.  The v4.1.0
    lifecycle originally assumed the uv layout for both managers, which made a
    healthy Windows Conda environment look broken immediately after creation.
    """
    env_dir = Path(env_dir)
    if platform.system() == "Windows":
        return (
            env_dir / "python.exe",
            env_dir / "python3.exe",
            env_dir / "Scripts" / "python.exe",
            env_dir / "Scripts" / "python3.exe",
        )
    return (env_dir / "bin" / "python", env_dir / "bin" / "python3")


def resolve_environment_python(env_dir: Path) -> Path:
    candidates = environment_python_candidates(env_dir)
    for candidate in candidates:
        if candidate.exists():
            return candidate
    # Callers still verify existence.  This fallback only gives diagnostics a
    # manager-appropriate expected path when environment creation is incomplete.
    env_dir = Path(env_dir)
    if platform.system() == "Windows" and (env_dir / "conda-meta").exists():
        return env_dir / "python.exe"
    return candidates[-1]


def resolve_environment_root(python_path: Path) -> Path:
    """Recover an environment root from either uv/venv or Conda Python."""
    python_path = Path(python_path)
    parent = python_path.parent
    if platform.system() == "Windows":
        return parent.parent if parent.name.lower() == "scripts" else parent
    return parent.parent if parent.name == "bin" else parent


def environment_path_entries(env_dir: Path, env_tool: str) -> list[Path]:
    """Return PATH entries needed to execute tools from a managed environment."""
    env_dir = Path(env_dir)
    if platform.system() != "Windows":
        candidates = [env_dir / "bin"]
    elif env_tool == "conda":
        # Important parts of a normal ``conda activate`` PATH on Windows.
        candidates = [
            env_dir,
            env_dir / "Library" / "mingw-w64" / "bin",
            env_dir / "Library" / "usr" / "bin",
            env_dir / "Library" / "bin",
            env_dir / "Scripts",
            env_dir / "bin",
        ]
    else:
        candidates = [env_dir / "Scripts"]

    result: list[Path] = []
    seen: set[str] = set()
    for candidate in candidates:
        key = os.path.normcase(os.path.abspath(str(candidate)))
        if candidate.exists() and key not in seen:
            seen.add(key)
            result.append(candidate)
    return result


def _python_in_env_dir(env_dir: Path) -> Path:
    # Compatibility alias for the lifecycle internals.
    return resolve_environment_python(env_dir)


def _bin_dir(env_dir: Path) -> Path:
    return env_dir / ("Scripts" if platform.system() == "Windows" else "bin")


def load_environment_config(config_path: str | os.PathLike[str] | None = None) -> dict:
    path = Path(config_path) if config_path else DEFAULT_VENV_CONFIG
    if not path.exists():
        path = DEFAULT_VENV_CONFIG
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def load_requirements(
    engine: str,
    env_tool: str,
    config_path: str | os.PathLike[str] | None = None,
) -> tuple[str, list[str]]:
    config = load_environment_config(config_path)
    engine_config = config.get(engine, {}).get(env_tool, {})
    packages = list(engine_config.get("packages", []))
    if packages and engine in {"pdf2zh", "pdf2zh_next"} and "bitstring>=4.3.0,<5" not in packages:
        packages.append("bitstring>=4.3.0,<5")
    # pdf2zh 1.9.11 imports TextTranslateRequest before parsing --help.
    if (
        packages and engine == "pdf2zh"
        and "tencentcloud-sdk-python-tmt<3.1" not in packages
    ):
        packages.append("tencentcloud-sdk-python-tmt<3.1")
    return (
        str(engine_config.get("python_version", "3.12")),
        packages,
    )


def _conda_info(*, timeout: float = 60) -> dict | None:
    if not shutil.which("conda"):
        return None
    try:
        result = subprocess.run(
            ["conda", "info", "--json"],
            capture_output=True,
            text=True,
            errors="replace",
            check=True,
            env=managed_python_env(),
            timeout=timeout,
        )
        return json.loads(result.stdout)
    except Exception:
        return None


def find_conda_env_path(name: str, *, timeout: float = 60) -> Path | None:
    info = _conda_info(timeout=timeout)
    if not info:
        return None
    for raw_path in info.get("envs", []):
        path = Path(raw_path)
        if path.name == name:
            return path
    for raw_dir in info.get("envs_dirs", []):
        path = Path(raw_dir) / name
        if path.exists():
            return path
    return None


def _query_conda_python(name: str) -> Path | None:
    """Ask conda which Python a named environment actually runs.

    Windows Conda layouts vary, and ``conda info --json`` can lag behind a
    freshly created environment. ``conda run -n ... python`` is the same
    lookup users get after ``conda activate``.
    """
    conda_path = shutil.which("conda")
    if not conda_path:
        return None
    command = [
        conda_path,
        "run",
        "-n",
        name,
        "python",
        "-c",
        "import sys; print(sys.executable)",
    ]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            errors="replace",
            env=managed_python_env(),
            timeout=180,
        )
    except Exception:
        return None
    for line in reversed((result.stdout or "").splitlines()):
        candidate = Path(line.strip().strip('"'))
        if candidate.is_file():
            return candidate
    return None


def _resolve_named_conda_python(name: str, env_dir: Path | None = None) -> Path | None:
    env_dir = env_dir or find_conda_env_path(name)
    if env_dir:
        python_path = resolve_environment_python(env_dir)
        if python_path.exists():
            return python_path
    queried = _query_conda_python(name)
    if queried is not None and queried.exists():
        return queried
    return None


def find_existing_environment(
    engine: str,
    env_tool: str = "auto",
    *,
    conda_lookup_timeout: float | None = None,
) -> tuple[str, Path, Path] | None:
    env_name = ENGINE_ENV_NAMES[engine]
    if env_tool in {"auto", "uv"}:
        env_dir = SERVER_ROOT / env_name
        python_path = _python_in_env_dir(env_dir)
        if python_path.exists():
            return "uv", env_dir, python_path
    if env_tool in {"auto", "conda"}:
        env_dir = find_conda_env_path(env_name, timeout=conda_lookup_timeout or 60)
        if conda_lookup_timeout is None:
            python_path = _resolve_named_conda_python(env_name, env_dir)
        else:
            python_path = resolve_environment_python(env_dir) if env_dir else None
        if python_path is not None and python_path.exists():
            return "conda", resolve_environment_root(python_path), python_path
    return None


def read_versions(python_path: Path, engine: str) -> dict[str, str | None]:
    names = VERSION_PACKAGES[engine]
    code = (
        "import json; "
        "from importlib.metadata import version, PackageNotFoundError; "
        f"names={names!r}; out={{}}; "
        "\nfor name in names:\n"
        "    try: out[name]=version(name)\n"
        "    except PackageNotFoundError: out[name]=None\n"
        "print(json.dumps(out))"
    )
    result = subprocess.run(
        [str(python_path), "-I", "-X", "utf8", "-c", code],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=managed_python_env(),
        timeout=60,
    )
    if result.returncode != 0:
        raise RuntimeError((result.stderr or "").strip() or "无法读取翻译环境版本")
    return json.loads(result.stdout)


def format_versions(versions: dict[str, str | None]) -> str:
    return ", ".join(
        f"{name}={value}" for name, value in versions.items() if value is not None
    )


def _runtime_command(python_path: Path, module: str) -> list[str]:
    env_dir = resolve_environment_root(python_path)
    executable = _bin_dir(env_dir) / (
        module + (".exe" if platform.system() == "Windows" else "")
    )
    if executable.exists():
        return [str(executable)]
    return [str(python_path), "-m", module]


def _file_stamp(path: Path):
    try:
        stat = path.stat()
        return stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino, stat.st_size
    except OSError:
        return None


def _console_script_python(launcher: Path) -> Path | None:
    """Recognize the generated console script, including pip/uv Windows stubs."""
    try:
        if launcher.suffix.lower() == ".exe":
            with ZipFile(launcher) as archive, launcher.open("rb") as executable:
                script = archive.getinfo("__main__.py")
                with archive.open(script) as module:
                    source = module.read(4096)
                start = max(script.header_offset - 4096, 0)
                executable.seek(start)
                stub_tail = executable.read(script.header_offset - start)
                shebang = stub_tail.rstrip(b"\r\n").rpartition(b"#!")[2]
                if not source.startswith(b"#!"):
                    source = b"#!" + shebang + b"\n" + source
        else:
            with launcher.open("rb") as script:
                source = script.read(4096)
        if not source.startswith(b"#!") or b"from pdf2zh_next.main import cli" not in source:
            return None
        interpreter = Path(source.splitlines()[0][2:].decode("utf-8").strip().strip('"'))
        if interpreter.is_absolute() and interpreter.name.lower().startswith("python"):
            return interpreter
    except (BadZipFile, KeyError, OSError, UnicodeError):
        pass
    return None


def _next_config_paths(package: Path) -> tuple[Path, Path]:
    config = package / "config"
    return config / "translate_engine_model.py", config / "main.py"


def _source_api_capability(package: Path) -> NativeApiCapability | None:
    settings_source, cli_source = _next_config_paths(package)
    if not (settings_source.is_file() and cli_source.is_file()):
        return None
    settings = ast.parse(settings_source.read_text(encoding="utf-8"))
    adapter = next(
        (node for node in settings.body if isinstance(node, ast.ClassDef)
         and node.name == "OpenAICompatibleSettings"),
        None,
    )
    cli = cli_source.read_text(encoding="utf-8")
    if adapter is None or _NEXT_CLI_FIELD_MAPPING not in cli:
        return None
    field = next(
        (node for node in adapter.body if isinstance(node, ast.AnnAssign)
         and isinstance(node.target, ast.Name)
         and node.target.id == "openai_compatible_api_protocol"),
        None,
    )
    if field is None:
        return NativeApiCapability.UNSUPPORTED
    if ast.unparse(field.annotation) in {"str", "str | None"}:
        return NativeApiCapability.SUPPORTED
    return None


def _resolve_next_source(
    python, flags, env, cwd, *, script_path=None, prepend=None, timeout=5,
):
    result = subprocess.run(
        [str(python), *flags, "-X", "utf8", "-c", _FIND_NEXT_SOURCE,
         str(script_path) if script_path is not None else "",
         str(prepend) if prepend else ""],
        capture_output=True, encoding="utf-8", errors="replace",
        cwd=cwd, env=env, timeout=timeout, check=True,
    )
    origin, search_path, babeldoc = json.loads(result.stdout.strip().splitlines()[-1])
    if not origin:
        raise FileNotFoundError("pdf2zh_next")
    return Path(origin), search_path, babeldoc


def _next_source_paths(python, flags, script_path, env, cwd, *, prepend=None):
    origin, search_path, babeldoc = _resolve_next_source(
        python, flags, env, cwd, script_path=script_path, prepend=prepend,
    )
    package = origin.parent
    watched = {
        origin, python, python.parent / "pyvenv.cfg",
        python.parent.parent / "pyvenv.cfg", package / "__main__.py",
        *_next_config_paths(package), package / 'config' / 'model.py',
        package / 'translator' / 'failover.py', package / 'translator' / 'utils.py',
        package / 'pool_runtime.py',
    }
    translation_config = Path(babeldoc).parent / "format/pdf/translation_config.py" if babeldoc else None
    if translation_config:
        watched.add(translation_config)
        watched.update(Path(babeldoc).parent / name for name in ('rust_layout_service.py', 'rust_translation_service.py'))
    for item in search_path:
        root = Path(item or cwd)
        watched.add(root / "babeldoc")
        watched.update((root / "pdf2zh_next", root / "pdf2zh_next.py"))
        if root.name in {"site-packages", "dist-packages"}:
            watched.add(root)
            watched.update(root.glob("*.pth"))
    return package, translation_config, tuple(sorted(watched))


def _next_help_api_capability(prefix, env, cwd) -> NativeApiCapability:
    result = subprocess.run(
        [*prefix, "--help"],
        capture_output=True, encoding="utf-8", errors="replace",
        cwd=cwd, env=env, timeout=5, check=True,
    )
    output = f"{result.stdout or ''}\n{result.stderr or ''}"
    if not re.search(r"(?<![\w-])--openaicompatible(?![\w-])", output):
        return NativeApiCapability.PROBE_FAILED
    if re.search(rf"(?<![\w-]){re.escape(NATIVE_API_PROTOCOL_FLAG)}(?![\w-])", output):
        return NativeApiCapability.SUPPORTED
    return NativeApiCapability.UNSUPPORTED


def _next_model_fields(package: Path):
    model = package / "config" / "model.py"
    if not model.is_file():
        return {}
    return {
        (cls.name, field.target.id): ast.unparse(field.annotation)
        for cls in ast.parse(model.read_text(encoding="utf-8")).body if isinstance(cls, ast.ClassDef)
        for field in cls.body if isinstance(field, ast.AnnAssign) and isinstance(field.target, ast.Name)
    }


def _translation_parameters(translation_config: Path | None) -> set[str]:
    if not translation_config or not translation_config.is_file():
        return set()
    return {
        arg.arg
        for cls in ast.parse(translation_config.read_text(encoding="utf-8")).body
        if isinstance(cls, ast.ClassDef) and cls.name == "TranslationConfig"
        for method in cls.body if isinstance(method, ast.FunctionDef) and method.name == "__init__"
        for arg in (*method.args.args, *method.args.kwonlyargs)
    }


def probe_native_api_runtime(prefix, env, *, cwd=None) -> NativeApiCapability:
    return _probe_next_runtime(prefix, env, cwd=cwd, need_api=True).native_api


def supports_translation_report(prefix, env) -> bool:
    capabilities = _probe_next_runtime(prefix, env)
    if capabilities.translation_report is None:
        raise RuntimeError("无法识别当前 pdf2zh_next 运行环境的报告能力。")
    return capabilities.translation_report


def supports_llm_failover(prefix, env) -> bool:
    return _probe_next_runtime(prefix, env).failover


def supports_account_pool(prefix, env) -> bool:
    return _probe_next_runtime(prefix, env).account_pool


def supports_llm_rpm(prefix, env) -> bool:
    return _probe_next_runtime(prefix, env).rpm


def _probe_next_runtime(
    prefix: list[str],
    env: Mapping[str, str],
    *,
    cwd: str | os.PathLike[str] | None = None,
    need_api: bool = False,
) -> NextCapabilities:
    """Inspect the selected Next launcher without starting its engine when possible."""
    root = Path(cwd or os.getcwd()).absolute()
    script = Path(prefix[0])
    if os.path.dirname(prefix[0]):
        launcher = script.absolute() if os.name == "nt" else root / script
    else:
        search_path = os.pathsep.join(str(root / item) for item in os.get_exec_path(env))
        match = shutil.which(str(script), path=search_path)
        if not match:
            return _FAILED_PROBE
        launcher = Path(match).absolute()
    stamp = _file_stamp(launcher)
    if stamp is None:
        return _FAILED_PROBE
    arguments = tuple(prefix[1:])
    lookup_env = tuple(sorted(
        (name, value) for name, value in env.items() if name.upper() in _PYTHON_LOOKUP_ENV
    ))
    key = (launcher, stamp, arguments, root, lookup_env)

    with _NATIVE_API_PROBE_LOCK:
        previous = _NATIVE_API_PROBES.get(key)
        if previous:
            expires, paths, stamps, capability = previous
            if ((not need_api or capability.native_api is not None)
                    and time.monotonic() < expires and stamps == tuple(map(_file_stamp, paths))):
                _NATIVE_API_PROBES.move_to_end(key)
                return capability

        try:
            module = arguments[-2:] == ("-m", "pdf2zh_next")
            wrapped = arguments[:2] == ("-u", str(NEXT_POLICY_RUNNER))
            python = launcher if module or wrapped else _console_script_python(launcher)
            paths = ()
            source_stamps = ()
            capability = None
            report = False
            failover = False
            rpm = False
            account_pool = False
            if python is not None:
                prepend = None
                python_flags = arguments[:-2]
                if wrapped:
                    script_path = NEXT_POLICY_RUNNER.parent
                    # table_runner adds the Server directory before loading Next.
                    prepend = NEXT_POLICY_RUNNER.resolve().parents[1]
                elif module:
                    script_path = root
                else:
                    script_path = launcher if launcher.suffix.lower() == ".exe" else launcher.parent
                package, translation_config, paths = _next_source_paths(
                    python, python_flags, script_path, env, root, prepend=prepend,
                )
                if wrapped:
                    paths = (*paths, NEXT_POLICY_RUNNER)
                if module and not (package / "__main__.py").is_file():
                    return _FAILED_PROBE
                source_stamps = tuple(map(_file_stamp, paths))
                capability = _source_api_capability(package)
                fields = _next_model_fields(package)
                rpm = fields.get(('TranslationSettings', 'rpm')) == 'int'
                parameters = _translation_parameters(translation_config)
                report = ('BasicSettings', 'translation_report') in fields and 'body_cache' in parameters
                if (report and {'working_dir', 'doc_layout_model'} <= parameters
                        and (package / 'pool_runtime.py').is_file()):
                    babel = translation_config.parents[2]
                    account_pool = all(
                        path.is_file() and marker in path.read_text(encoding='utf-8')
                        for path, marker in ((package / 'config/main.py', '--pool-task-id'),
                                             (babel / 'rust_layout_service.py', 'supports_layout_permit = True'),
                                             (babel / 'rust_translation_service.py', 'marks_body_batches = True'))
                    )
                failover = (report and (package / 'translator/failover.py').is_file()
                            and (package / 'translator/utils.py').is_file()
                            and ('BasicSettings', 'llm_failover_file') in fields
                            and 'FailoverTranslator' in (package / 'translator/utils.py').read_text(encoding='utf-8'))
            # A standalone bundle or an unfamiliar CLI layout needs real help
            # output once. Recheck wrapper scripts periodically as their target
            # can change independently of the wrapper file itself.
            expires = float("inf")
            if need_api and capability is None:
                capability = _next_help_api_capability([str(launcher), *arguments], env, root)
                expires = time.monotonic() + 60
        except (OSError, ValueError, IndexError, SyntaxError, subprocess.SubprocessError):
            return _FAILED_PROBE

        if source_stamps != tuple(map(_file_stamp, paths)):
            return _FAILED_PROBE
        capability = NextCapabilities(capability, report, failover, rpm, account_pool)
        if capability.native_api is not NativeApiCapability.PROBE_FAILED:
            _NATIVE_API_PROBES[key] = (expires, paths, source_stamps, capability)
            _NATIVE_API_PROBES.move_to_end(key)
            if len(_NATIVE_API_PROBES) > 32:
                _NATIVE_API_PROBES.popitem(last=False)
        return capability


def runtime_supports_deepseek_thinking(
    python_path: Path,
    *,
    env: Mapping[str, str] | None = None,
    isolated: bool = False,
) -> bool:
    """Check DeepSeek V4 capability without importing or starting pdf2zh_next.

    pdf2zh_next 2.9.0 imports BabelDOC/high-level modules before its CLI parser
    runs, so ``pdf2zh_next --help`` is not a safe health probe: on some Macs it
    can spend more than a minute in import/asset initialization.  We instead
    resolve the engine package in the target interpreter without importing it.
    This works for both wheels and editable checkouts and verifies the DeepSeek
    setting fields and upstream underscore-to-hyphen CLI argument generation.
    """
    try:
        runtime_env = (
            managed_python_env(env)
            if isolated
            else dict(os.environ if env is None else env)
        )
        flags = ["-I"] if isolated else []
        origin, _, _ = _resolve_next_source(
            python_path, flags, runtime_env, SERVER_ROOT, timeout=20,
        )
        settings_source, cli_source = _next_config_paths(origin.parent)
        settings = settings_source.read_text(encoding="utf-8")
        cli = cli_source.read_text(encoding="utf-8")
        fields = ("deepseek_thinking_mode", "deepseek_reasoning_effort")
        return (
            all(field in settings for field in fields)
            and _NEXT_CLI_FIELD_MAPPING in cli
        )
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return False


def _package_manager_env() -> dict[str, str]:
    env = managed_python_env()
    env.setdefault("UV_HTTP_CONNECT_TIMEOUT", "10")
    env.setdefault("UV_HTTP_TIMEOUT", "120")
    env.setdefault("UV_HTTP_RETRIES", "5")
    return env


def _build_install_command(
    env_tool: str,
    python_path: Path,
    requirements: Iterable[str],
    index_url: str,
    *,
    reinstall: bool = False,
    upgrade: bool = False,
) -> list[str] | None:
    requirements = install_sources(requirements, python_path)
    if env_tool == "uv":
        uv_path = shutil.which("uv")
        if not uv_path:
            return None
        command = [uv_path, "pip", "install"]
        if upgrade:
            command.append("--upgrade")
        if reinstall:
            command.append("--reinstall")
        command.extend(
            ["--index-url", index_url, *requirements, "--python", str(python_path)]
        )
        return command
    command = [str(python_path), "-I", "-m", "pip", "install"]
    if upgrade:
        command.append("--upgrade")
    if reinstall:
        command.append("--force-reinstall")
    command.extend(["--index-url", index_url, *requirements])
    return command


def choose_install_sources(
    engine: str,
    env_tool: str,
    python_path: Path,
    requirements: list[str],
    preferred_index: str | None = None,
    network_timeout: float = 4.0,
) -> list[str]:
    results = probe_indexes(
        PRIMARY_PACKAGES[engine],
        preferred_index=preferred_index,
        timeout=network_timeout,
    )
    print_probe_report(results)
    # Full resolution belongs to the visible installer, which already retries
    # the next source on failure. Repeating it here can download every wheel
    # once per mirror before installation even begins.
    return [result.url for result in usable_indexes(results)]


def _remove_conda_env(name: str) -> None:
    if not shutil.which("conda") or not find_conda_env_path(name):
        return
    try:
        subprocess.run(
            ["conda", "env", "remove", "-n", name, "-y"],
            cwd=SERVER_ROOT,
            check=False,
            env=managed_python_env(),
            timeout=1200,
        )
    except Exception:
        pass


def _create_uv_environment(path: Path, python_version: str) -> Path:
    uv_path = shutil.which("uv")
    if not uv_path:
        raise RuntimeError("未找到 uv")
    existing = resolve_environment_python(path)
    if existing.exists():
        return existing
    shutil.rmtree(path, ignore_errors=True)
    # The launcher already resolved this interpreter. A Windows machine can
    # forbid traversal of the managed 3.12 junction while allowing the real exe.
    command = [uv_path, "venv", str(path), "--python", python_version]
    if (sys.platform == 'win32' and sys.implementation.name == 'cpython'
            and python_version == f'{sys.version_info.major}.{sys.version_info.minor}'):
        # uv venv can put the inaccessible junction back in pyvenv.cfg even
        # when passed the absolute executable. CPython keeps the concrete path.
        command = [sys._base_executable, "-I", "-m", "venv", "--without-pip", str(path)]
    subprocess.run(
        command,
        cwd=SERVER_ROOT,
        check=True,
        env=_package_manager_env(),
        timeout=1200,
    )
    python_path = resolve_environment_python(path)
    if not python_path.exists():
        raise RuntimeError(f"uv 环境没有生成 Python 可执行文件: {path}")
    return python_path


def _create_conda_environment(name: str, python_version: str) -> tuple[Path, Path]:
    conda_path = shutil.which("conda")
    if not conda_path:
        raise RuntimeError("未找到 conda")
    python_path = _resolve_named_conda_python(name)
    if python_path is not None:
        return resolve_environment_root(python_path), python_path
    subprocess.run(
        [
            conda_path,
            "create",
            "-n",
            name,
            f"python={python_version}",
            "pip",
            "-y",
        ],
        cwd=SERVER_ROOT,
        check=True,
        env=managed_python_env(),
        timeout=1200,
    )
    python_path = _resolve_named_conda_python(name)
    if python_path is None or not python_path.exists():
        raise RuntimeError(
            f"conda 环境 {name} 创建后仍找不到 Python 可执行文件。"
            "请在终端执行 `conda activate " + name + "` 后运行 `where python`（Windows）"
            "或 `which python` 确认环境是否可用。"
        )
    return resolve_environment_root(python_path), python_path


def _cleanup_legacy_sidecar_environments(engine: str, env_tool: str) -> None:
    # Wenyi has never used staging/backup environments. Do not remove user data
    # that happens to use those names.
    if engine == "wenyi":
        return
    env_name = ENGINE_ENV_NAMES[engine]
    if env_tool == "uv":
        shutil.rmtree(SERVER_ROOT / f"{env_name}.staging", ignore_errors=True)
        shutil.rmtree(SERVER_ROOT / f"{env_name}.backup", ignore_errors=True)
        return
    _remove_conda_env(f"{env_name}-staging")
    _remove_conda_env(f"{env_name}-backup")


def _ensure_canonical_environment(
    engine: str,
    env_tool: str,
    python_version: str,
) -> tuple[Path, Path]:
    env_name = ENGINE_ENV_NAMES[engine]
    if env_tool == "uv":
        env_dir = SERVER_ROOT / env_name
        python_path = _create_uv_environment(env_dir, python_version)
        return env_dir, python_path
    return _create_conda_environment(env_name, python_version)


def _run_install(
    env_tool: str,
    python_path: Path,
    requirements: list[str],
    sources: list[str],
    *,
    reinstall: bool = False,
    upgrade: bool = False,
) -> bool:
    for position, index_url in enumerate(sources, start=1):
        command = _build_install_command(
            env_tool,
            python_path,
            requirements,
            index_url,
            reinstall=reinstall,
            upgrade=upgrade,
        )
        if command is None:
            return False
        print(f"\n📦 使用下载源: {index_url}")
        try:
            subprocess.run(
                command,
                cwd=SERVER_ROOT,
                check=True,
                env=_package_manager_env(),
                timeout=1200,
            )
            return True
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            print(f"❌ 安装失败: {exc}")
            if position < len(sources):
                print("↪ 自动切换到下一已验证下载源。")
    return False


def managed_runtime_health(
    engine: str,
    python_path: Path,
) -> tuple[bool, str]:
    """Verify PDF2zh Next native dependencies resolve inside its managed runtime.

    Metadata-only checks miss damaged binary wheels. In particular, Pydantic 2
    can leave importable Python wrappers while ``_pydantic_core`` is absent or
    is accidentally resolved from a global Python installation. Avoid the
    heavyweight pdf2zh_next CLI startup and import only its small critical
    native dependency chain. Also check BabelDOC's legacy BitStream API, which
    bitstring 5.x removed despite BabelDOC's open-ended dependency metadata.
    """
    if engine == "pdf2zh":
        # Probe only the exact legacy SDK import; no model/assets startup.
        check = (
            "import json; "
            "out={'ok': True, 'reason': 'ok'}; "
            "\ntry:\n"
            "    from tencentcloud.tmt.v20180321.models import TextTranslateRequest, TextTranslateResponse\n"
            "except Exception as exc:\n"
            "    out={'ok': False, 'reason': type(exc).__name__ + ': ' + str(exc)}\n"
            "print(json.dumps(out, ensure_ascii=False))"
        )
        try:
            result = subprocess.run(
                [str(python_path), "-I", "-X", "utf8", "-c", check],
                cwd=SERVER_ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=managed_python_env(),
                timeout=30,
            )
            if result.returncode != 0:
                return False, (result.stderr or result.stdout or "unknown").strip()
            payload = json.loads((result.stdout or "").strip() or "{}")
            return bool(payload.get("ok")), str(payload.get("reason") or "unknown")
        except Exception as exc:
            return False, f"{type(exc).__name__}: {exc}"
    if engine != "pdf2zh_next":
        return True, "ok"

    modules = ["pydantic", "pydantic_core", "pydantic_core._pydantic_core", "bitstring"]
    code = (
        "import importlib, json, os, sys; "
        "root=os.path.normcase(os.path.realpath(sys.prefix)); "
        f"names={modules!r}; "
        "out={'ok': True, 'reason': 'ok', 'root': root}; "
        "\ntry:\n"
        "    for name in names:\n"
        "        module=importlib.import_module(name)\n"
        "        origin=getattr(module, '__file__', None)\n"
        "        if not origin:\n"
        "            raise RuntimeError(name + ' 没有可验证的文件路径')\n"
        "        origin=os.path.normcase(os.path.realpath(origin))\n"
        "        try:\n"
        "            inside=os.path.commonpath((root, origin)) == root\n"
        "        except ValueError:\n"
        "            inside=False\n"
        "        if not inside:\n"
        "            raise RuntimeError(name + ' 来自托管环境之外: ' + origin)\n"
        "    from bitstring import BitStream\n"
        "    BitStream()\n"
        "except Exception as exc:\n"
        "    out={'ok': False, 'reason': type(exc).__name__ + ': ' + str(exc), 'root': root}\n"
        "print(json.dumps(out, ensure_ascii=False))"
    )
    try:
        result = subprocess.run(
            [str(python_path), "-I", "-X", "utf8", "-c", code],
            cwd=SERVER_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=managed_python_env(),
            timeout=30,
        )
        if result.returncode != 0:
            reason = (result.stderr or result.stdout or "unknown error").strip()
            return False, reason
        payload = json.loads((result.stdout or "").strip() or "{}")
        return bool(payload.get("ok")), str(payload.get("reason") or "unknown error")
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def validate_environment(
    engine: str,
    python_path: Path,
    requirements: list[str],
    *,
    require_deepseek_thinking: bool = False,
) -> bool:
    try:
        code = (
            "from packaging.requirements import Requirement; "
            "from importlib.metadata import version; "
            f"reqs={requirements!r}; "
            "\nfor raw in reqs:\n"
            "    req=Requirement(raw)\n"
            "    installed=version(req.name)\n"
            "    assert not req.specifier or req.specifier.contains(installed), (raw, installed)\n"
        )
        result = subprocess.run(
            [str(python_path), "-I", "-X", "utf8", "-c", code],
            cwd=SERVER_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=managed_python_env(),
            timeout=90,
        )
        if result.returncode != 0:
            print("❌ 环境依赖完整性检查失败:", (result.stderr or result.stdout or "子进程未返回诊断输出").strip())
            return False
        if engine == "wenyi":
            # The package manager owns dependency resolution; runtime errors belong to the CLI/bridge.
            return True
        healthy, reason = managed_runtime_health(engine, python_path)
        if not healthy:
            print(f"❌ {engine} 关键运行时依赖检查失败: {reason}")
            return False
        module = "pdf2zh_next" if engine == "pdf2zh_next" else "pdf2zh"
        env_dir = resolve_environment_root(python_path)
        suffix = ".exe" if platform.system() == "Windows" else ""
        cli_name = module + suffix
        executable = next(
            (
                candidate
                for candidate in (
                    _bin_dir(env_dir) / cli_name,
                    env_dir / cli_name,
                )
                if candidate.exists()
            ),
            None,
        )
        if executable is None:
            print(f"❌ {module} CLI 入口不存在: {_bin_dir(env_dir) / cli_name}")
            return False

        # Do not launch the heavyweight pdf2zh_next CLI help path here. Upstream imports
        # BabelDOC/high-level modules before CLI parsing, so --help can be a
        # heavyweight operation and is not a reliable installation probe.
        if require_deepseek_thinking and engine == "pdf2zh_next":
            if not runtime_supports_deepseek_thinking(
                python_path,
                env=managed_python_env(),
                isolated=True,
            ):
                print("❌ pdf2zh_next 缺少 DeepSeek V4 thinking capability")
                return False
        return True
    except Exception as exc:
        print(f"❌ 环境验证失败: {exc}")
        return False


def transactional_install_or_update(
    engine: str = "pdf2zh_next",
    *,
    env_tool: str = "auto",
    config_path: str | os.PathLike[str] | None = None,
    preferred_index: str | None = None,
    network_timeout: float = 4.0,
    require_deepseek_thinking: bool = False,
    force_reinstall: bool = False,
) -> tuple[bool, str | None, Path | None]:
    if engine not in ENGINE_ENV_NAMES:
        raise ValueError(f"Unknown engine: {engine}")
    existing = find_existing_environment(engine, env_tool)
    selected_tool = existing[0] if existing else None
    if selected_tool is None:
        candidates = [env_tool] if env_tool in {"uv", "conda"} else ["uv", "conda"]
        selected_tool = next((tool for tool in candidates if shutil.which(tool)), None)
    if selected_tool is None:
        print("❌ 未找到可用的 uv 或 conda，无法创建翻译环境。")
        return False, None, None
    python_version, requirements = load_requirements(engine, selected_tool, config_path)
    if not requirements:
        print(f"❌ {engine} 没有声明安装依赖。")
        return False, selected_tool, existing[1] if existing else None
    try:
        _cleanup_legacy_sidecar_environments(engine, selected_tool)
        print("\n📦 将在当前翻译环境中直接安装/更新依赖，不再创建 staging 或 backup 环境。")
        if existing:
            env_dir, python_path = existing[1], existing[2]
            print(f"   使用已有 {selected_tool} 环境: {env_dir}")
            print(f"   Python: {python_path}")
        else:
            print(f"   正在创建 {selected_tool} 环境: {ENGINE_ENV_NAMES[engine]}")
            env_dir, python_path = _ensure_canonical_environment(
                engine, selected_tool, python_version
            )
            print(f"   Python: {python_path}")
        if not python_path.exists():
            print(f"❌ 找不到 Python 可执行文件: {python_path}")
            return False, selected_tool, env_dir
        if existing and not force_reinstall and engine != "wenyi":
            healthy, reason = managed_runtime_health(engine, python_path)
            if not healthy:
                force_reinstall = True
                print(f"🔧 检测到 {engine} 关键依赖损坏，将重新安装完整依赖: {reason}")
        before_versions = None
        try:
            before_versions = read_versions(python_path, engine)
        except Exception:
            pass
        sources = choose_install_sources(
            engine,
            selected_tool,
            python_path,
            requirements,
            preferred_index=preferred_index,
            network_timeout=network_timeout,
        )
        if not sources:
            print("❌ 没有可用的下载源，请检查网络或镜像设置。")
            return False, selected_tool, env_dir
        if not _run_install(
            selected_tool,
            python_path,
            requirements,
            sources,
            reinstall=force_reinstall,
            upgrade=(engine == "wenyi"),
        ):
            return False, selected_tool, env_dir
        if not validate_environment(
            engine,
            python_path,
            requirements,
            require_deepseek_thinking=require_deepseek_thinking,
        ):
            return False, selected_tool, env_dir
        after_versions = read_versions(python_path, engine)
        print("\n✅ 翻译环境已更新。")
        if before_versions:
            print("   更新前:", format_versions(before_versions))
        print("   当前:", format_versions(after_versions))
        return True, selected_tool, env_dir
    except Exception as exc:
        print(f"\n⚠️ 翻译环境安装/更新失败: {exc}")
        restored = find_existing_environment(engine, selected_tool)
        if restored:
            print("   仍将尝试使用当前翻译环境。如果翻译异常，请重新运行 python update_packages.py。")
        else:
            print("   当前没有可用翻译环境；可以稍后重新尝试。")
        return False, selected_tool, restored[1] if restored else None


def server_version_from_source() -> str:
    try:
        text = (SERVER_ROOT / "server.py").read_text(encoding="utf-8")
        match = re.search(
            r'^__version__\s*=\s*["\']([^"\']+)["\']', text, re.MULTILINE
        )
        return match.group(1) if match else "unknown"
    except Exception:
        return "unknown"


def package_update_state_path() -> Path:
    return SERVER_ROOT / "config" / "package_update_state.json"


def read_package_update_state() -> dict:
    try:
        with package_update_state_path().open("r", encoding="utf-8") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}


def write_package_update_state(server_version: str, status: str) -> None:
    path = package_update_state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".json.tmp")
    with temp.open("w", encoding="utf-8") as handle:
        json.dump(
            {
                "server_version": server_version,
                "baseline": PDF2ZH_NEXT_BASELINE,
                "status": status,
            },
            handle,
            ensure_ascii=False,
            indent=2,
        )
    os.replace(temp, path)


def _server_cli_bool(name: str, default: bool = False) -> bool:
    flag = "--" + name
    args = sys.argv[1:]
    for index, value in enumerate(args):
        if value == flag and index + 1 < len(args):
            return str(args[index + 1]).strip().lower() in {"1", "true", "yes", "y"}
        prefix = flag + "="
        if value.startswith(prefix):
            return value[len(prefix):].strip().lower() in {"1", "true", "yes", "y"}
    return default


def maybe_prompt_existing_user_update(
    *,
    env_tool: str = "auto",
    config_path: str | os.PathLike[str] | None = None,
    preferred_index: str | None = None,
) -> None:
    if not can_prompt_for_update() or _server_cli_bool("enable_winexe"):
        return
    existing = find_existing_environment("pdf2zh_next", env_tool)
    if not existing:
        return
    server_version = server_version_from_source()
    state = read_package_update_state()
    if (
        state.get("server_version") == server_version
        and state.get("baseline") == PDF2ZH_NEXT_BASELINE
        and state.get("status") in {
            "success",
            "declined",
            "failed",
            "skipped",
        }
    ):
        return
    try:
        versions = read_versions(existing[2], "pdf2zh_next")
        current = versions.get("pdf2zh-next") or "unknown"
    except Exception:
        versions = {}
        current = "unknown"
    if pdf2zh_next_matches_baseline(versions):
        write_package_update_state(server_version, "skipped")
        print(
            f"✅ 当前翻译环境已匹配测试基线：{format_versions(PDF2ZH_NEXT_BASELINE)}，跳过更新。"
        )
        return
    has_thinking = runtime_supports_deepseek_thinking(
        existing[2],
        env=managed_python_env(),
        isolated=True,
    )
    print("\n" + "─" * 60)
    print("🔄 检测到已有 Python 翻译环境")
    print(f"当前 pdf2zh_next: {current}")
    print(f"当前依赖: {format_versions(versions) or '未知'}")
    print(f"推荐测试基线: {format_versions(PDF2ZH_NEXT_BASELINE)}")
    print("默认配置会安装上述固定版本；已有的更高版本也可能被调整到测试基线。")
    if has_thinking:
        print("当前环境已支持 DeepSeek V4 思考控制；仍可检查其他兼容依赖更新。")
    else:
        print(f"Zotero PDF2zh v{server_version} 的 DeepSeek V4 思考控制需要新版运行时。")
    print("更新会在当前 conda/uv 环境中直接安装依赖，不再创建 staging 或 backup 环境。")
    print("\n[Y] 检查并更新（推荐）")
    print("[N] 暂不更新")
    try:
        answer = input("\n选择 [Y/n]: ").strip().lower()
    except (EOFError, KeyboardInterrupt):
        answer = "n"
    if answer in {"", "y", "yes"}:
        success, _, _ = transactional_install_or_update(
            "pdf2zh_next",
            env_tool=existing[0],
            config_path=config_path,
            preferred_index=preferred_index,
            require_deepseek_thinking=True,
        )
        write_package_update_state(server_version, "success" if success else "failed")
        if not success:
            print(
                "⚠️ 本次更新未完成。"
                "本版本不会再次自动询问，可稍后运行 python update_packages.py 重试。"
            )
    else:
        write_package_update_state(server_version, "declined")
        print("👌 已保留当前翻译环境；本 Server 版本不会再次询问。")
