"""Server 运行时偏好持久化（如最大并行任务数），避免强制通过命令行参数配置。"""

from __future__ import annotations

import json
import os
import threading
import tempfile
from pathlib import Path
from typing import Any

_PREFS_LOCK = threading.Lock()
MIN_CONCURRENT_JOBS = 1
MAX_CONCURRENT_JOBS = 8


def clamp_max_concurrent_jobs(value: int) -> int:
    if type(value) is not int or not MIN_CONCURRENT_JOBS <= value <= MAX_CONCURRENT_JOBS:
        raise ValueError("max_concurrent_jobs 必须为 1 到 8 的整数。")
    return value


def server_prefs_path(config_folder: str | os.PathLike[str]) -> Path:
    return Path(config_folder) / "server_prefs.json"


def _read_prefs(path: Path) -> dict[str, Any]:
    try:
        content = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    prefs = json.loads(content)
    if not isinstance(prefs, dict):
        raise ValueError(f"{path.name} 必须包含 JSON 对象。")
    return prefs


def load_server_prefs(config_folder: str | os.PathLike[str]) -> dict[str, Any]:
    with _PREFS_LOCK:
        return _read_prefs(server_prefs_path(config_folder))


def save_server_prefs(
    config_folder: str | os.PathLike[str],
    updates: dict[str, Any],
) -> dict[str, Any]:
    path = server_prefs_path(config_folder)
    with _PREFS_LOCK:
        current = _read_prefs(path)
        current.update(updates)
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=path.parent) as work:
            tmp = Path(work, path.name)
            tmp.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, path)
        return current
