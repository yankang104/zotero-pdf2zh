"""Server 本地端口自动协商与发现文件管理。

目标：当默认端口 8891 被其他本机软件占用时，Server 自动顺延到 8890..8899 内的
空闲端口（全部满时由系统分配临时空闲端口），并将实际端口原子写入
`~/.zotero-pdf2zh/server-port.json`，供 Zotero 插件在原地址不可用时查找服务。
"""

from __future__ import annotations

import json
import os
import socket
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Callable, Optional, Sequence

from utils.logging_setup import get_logger

logger = get_logger('port')

AUTO_PORT_POOL: tuple[int, ...] = tuple(range(8890, 8900))
PORT_DISCOVERY_ENV = "ZOTERO_PDF2ZH_PORT_FILE"


def default_port_discovery_path() -> Path:
    override = os.environ.get(PORT_DISCOVERY_ENV, "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".zotero-pdf2zh" / "server-port.json"


def _bind_probe_host(host: str) -> str:
    cleaned = str(host or "").strip()
    if cleaned in ("", "localhost"):
        return "127.0.0.1"
    return cleaned


def is_port_available(host: str, port: int) -> bool:
    """通过实际 bind 探测端口是否空闲。"""
    probe_host = _bind_probe_host(host)
    port_num = port
    family = socket.AF_INET6 if ":" in probe_host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as binder:
        if os.name == "nt":
            binder.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            binder.bind((probe_host, port_num))
            return True
        except OSError:
            return False


def pick_ephemeral_port(host: str = "127.0.0.1") -> Optional[int]:
    probe_host = _bind_probe_host(host)
    family = socket.AF_INET6 if ":" in probe_host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((probe_host, 0))
            return int(sock.getsockname()[1])
        except OSError:
            return None


def resolve_server_port(
    preferred_port: int,
    *,
    explicit_port: bool = False,
    reuse_running: bool = False,
    reuse_version: Optional[str] = None,
    host: str = "127.0.0.1",
    probe_fn: Optional[Callable[[int], Optional[str]]] = None,
    available_fn: Optional[Callable[[str, int], bool]] = None,
    port_pool: Sequence[int] = AUTO_PORT_POOL,
) -> tuple[str, int, Optional[str]]:
    """决定 Server 最终监听端口。

    返回值: `(action, port, existing_version)`
    - `("reuse", port, version)`: 该端口服务满足启动器指定的版本要求
    - `("bind", port, None)`: 首选端口可用，直接绑定
    - `("fallback", port, None)`: 默认端口被其他程序占用，自动顺延到端口池内空闲端口
    - `("ephemeral", port, None)`: 端口池全被占用，由系统分配临时空闲端口
    - `("conflict", port, None)`: 用户显式指定了被占用的端口，或无法分配可用端口
    """
    if not 1 <= preferred_port <= 65535:
        raise ValueError("端口号必须为 1 到 65535 的整数。")
    check_available = available_fn or is_port_available
    candidates: list[int] = [int(preferred_port)]
    if not explicit_port:
        for p in port_pool:
            p_int = int(p)
            if p_int not in candidates:
                candidates.append(p_int)

    if reuse_running and callable(probe_fn):
        for candidate in candidates:
            if not check_available(host, candidate):
                version = probe_fn(candidate)
                if version and (reuse_version is None or version == reuse_version):
                    return ("reuse", candidate, version)

    if check_available(host, preferred_port):
        return ("bind", int(preferred_port), None)

    if explicit_port:
        return ("conflict", int(preferred_port), None)

    for candidate in candidates[1:]:
        if check_available(host, candidate):
            return ("fallback", candidate, None)

    ephemeral = pick_ephemeral_port(host)
    if ephemeral:
        return ("ephemeral", ephemeral, None)
    return ("conflict", int(preferred_port), None)


def write_port_discovery(
    port: int,
    *,
    host: str = "127.0.0.1",
    version: str = "",
    path: Optional[Path] = None,
) -> Optional[Path]:
    target = Path(path) if path is not None else default_port_discovery_path()
    client_host = "127.0.0.1" if str(host or "").strip() in ("", "0.0.0.0", "::", "localhost") else str(host).strip()
    url_host = f"[{client_host}]" if ":" in client_host else client_host
    payload = {
        "port": int(port),
        "host": client_host,
        "url": f"http://{url_host}:{int(port)}",
        "pid": os.getpid(),
        "version": str(version or ""),
        "updatedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    tmp = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent,
                                         prefix=target.name + ".", suffix=".tmp", delete=False) as stream:
            tmp = Path(stream.name)
            json.dump(payload, stream, ensure_ascii=False, indent=2)
        os.replace(tmp, target)
        return target
    except OSError as exc:
        logger.warning("无法写入端口发现文件 %s: %s", target, exc)
        return None
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def clear_port_discovery(
    *,
    pid: Optional[int] = None,
    path: Optional[Path] = None,
) -> bool:
    target = Path(path) if path is not None else default_port_discovery_path()
    expected_pid = os.getpid() if pid is None else int(pid)
    try:
        if not target.is_file():
            return False
        data = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or data.get("pid") != expected_pid:
            return False
        target.unlink()
        return True
    except (OSError, ValueError) as exc:
        logger.warning("无法清理端口发现文件 %s: %s", target, exc)
        return False
