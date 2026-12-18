"""Read the worker's private progress file without forwarding provider settings."""

import json
import re
import threading
from contextlib import contextmanager
from pathlib import Path

_REASONS = {
    "": "",
    "quota": "额度不足",
    "network": "连接失败",
    "timeout": "超时",
    "invalid_response": "返回内容无效",
    "401": "401 鉴权失败",
    "403": "403 无权限",
    "429": "429 限流",
    "502": "502 上游服务不可用",
    "503": "503 服务不可用",
    "504": "504 网关等待上游响应超时",
}


def read_status(path, names):
    def name(index):
        if type(index) is not int or not 0 <= index < len(names):
            raise ValueError
        return names[index]

    def reason(value):
        if value not in _REASONS and not re.fullmatch("[45][0-9]{2}", value):
            raise ValueError
        return value

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data["state"] not in ("active", "waiting", "exhausted") or data[
            "round"
        ] not in (1, 2):
            return None
        if len(data["providers"]) != len(names):
            return None
        history = [
            {
                "from": name(h["from"]),
                "to": name(h["to"]),
                "reason": reason(h["reason"]),
            }
            for h in data["history"]
        ]
        providers = []
        for service, item in zip(names, data["providers"]):
            counts = {k: item[k] for k in ("requests", "failures", "tokens")}
            if any(type(n) is not int or n < 0 for n in counts.values()):
                return None
            providers.append(
                dict(counts, service=service, reason=reason(item["reason"]))
            )
        return {
            "current": name(data["current"]),
            "switches": len(history),
            "history": history,
            "providers": providers,
            "state": data["state"],
            "round": data["round"],
        }
    except (TypeError, KeyError, OSError, ValueError):
        return None


def exhaustion_message(snapshot):
    reasons = "，".join(
        f"{item['service']}（{_REASONS.get(item['reason'], item['reason'])}）"
        for item in snapshot["providers"]
        if item["reason"]
    )
    return f"所有翻译服务均不可用，已尝试 {snapshot['round']} 轮。{reasons}"


@contextmanager
def watch_failover(task_id, names, runtime_config):
    if not names:
        yield
        return
    from utils.task_manager import task_manager

    status = Path(runtime_config).with_name("failover-status.json")
    stop = threading.Event()

    def refresh():
        snapshot = read_status(status, names)
        if snapshot and task_id:
            task_manager.update_task(task_id, {"failover": snapshot})
        return snapshot

    def watch():
        while not stop.wait(0.3):
            refresh()

    thread = threading.Thread(target=watch, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()
        final = refresh()
    if not final or final["state"] != "active":
        raise RuntimeError("自动切换未正常结束，未发布译文。")
