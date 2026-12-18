"""固定错误说明和本地未知错误指纹统计。错误正文仅用于分类，不进入统计文件。"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
from datetime import datetime
from pathlib import Path
from typing import Callable, Optional

from utils.log_tee import sanitize_log_text

MatchFn = Callable[[str, str], bool]

_LEDGER_LOCK = threading.Lock()
_MAX_UNKNOWN_ENTRIES = 100

_RETRY_NOISE_RE = re.compile(
    r"(?:\bretrying\b.*?\bin\s+\d+(?:\.\d+)?\s*seconds\b)"
    r"|(?:\bbefore_sleep\b)"
    r"|(?:\bretry\s+attempt\b)"
    r"|(?:\bwill\s+retry\b)"
    r"|(?:\bbacking\s+off\b)",
    re.IGNORECASE,
)
_HOME_PATH_RE = re.compile(
    r"(?:/Users/[^/\s'\":]+|/home/[^/\s'\":]+|[A-Za-z]:\\Users\\[^\\\s'\":]+)"
)
_HEX_OR_NUM_RE = re.compile(r"\b(?:0x[0-9a-fA-F]+|\d{2,})\b")
_REQUEST_WINDOW_RE = re.compile(
    r"\bmaximum\s+([1-9][0-9]{0,14})\s+requests?\s+in\s+"
    r"([1-9][0-9]{0,14})\s+(minute|second)s?\b", re.IGNORECASE,
)


def _any(lower: str, *parts: str) -> bool:
    return any(part in lower for part in parts)


def _rule(code: str, user: str, hint: str, match: MatchFn) -> dict:
    return {"code": code, "user": user, "hint": hint, "match": match}


def sanitize_diagnostic_sample(text: str) -> str:
    """脱敏报错片段中的密钥与本地用户目录名。"""
    cleaned = sanitize_log_text(str(text or ""))
    cleaned = _HOME_PATH_RE.sub("~", cleaned)
    return cleaned.strip()


def compute_error_fingerprint(text: str) -> str:
    """对报错核心行做归一化指纹（8 位十六进制），用于去重统计未覆盖错误。"""
    sample = sanitize_diagnostic_sample(text)
    if not sample:
        return "00000000"
    lines = [
        ln.strip()
        for ln in sample.splitlines()
        if ln.strip()
        and not ln.strip().startswith(("Traceback", "File "))
        and not _RETRY_NOISE_RE.search(ln)
    ]
    anchor = (lines[-1] if lines else sample.splitlines()[-1]).lower()
    normalized = _HEX_OR_NUM_RE.sub("#", anchor)
    normalized = " ".join(normalized.split())[:240]
    return hashlib.sha256(normalized.encode("utf-8", errors="replace")).hexdigest()[:8]


def _client_access_restricted(_text: str, lower: str) -> bool:
    if "permissiondeniederror" not in lower and not re.search(
        r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*403\b|\b403\s+forbidden\b",
        lower,
    ):
        return False

    # Rich can insert a newline inside the provider's Chinese response.
    compact = re.sub(r"\s+", "", lower)
    return _any(
        compact,
        "本站仅支持编程客户端使用",
        "脚本、sdk直连和第三方聊天客户端暂不支持",
    )


# 规则顺序有讲究：
# - API_QUOTA_EXCEEDED 必须在 API_RATE_LIMIT 前（OpenAI 欠费会返回 HTTP 429 + insufficient_quota）
# - LOCAL_SERVICE_UNREACHABLE 必须在 NETWORK_CONNECTION_FAILED 前（区分本地 Ollama 未启动与外部网络代理问题）
ERROR_RULES: list[dict] = [
    _rule(
        'LLM_FAILOVER_EXHAUSTED', '所有可用翻译服务均请求失败。',
        '请检查服务状态或稍后重试。已启用的翻译缓存仍可复用。',
        lambda t, l: 'llm_failover_exhausted' in l,
    ),
    _rule(
        "LEGACY_TENCENT_SDK_INCOMPATIBLE",
        "旧版 pdf2zh 的腾讯云翻译 SDK 不兼容。",
        "在 Server 目录运行 python manage_packages.py doctor，检查旧版引擎环境。",
        lambda t, l: (
            "cannot import name 'texttranslaterequest'" in l
            and "tencentcloud" in l
        ),
    ),
    _rule(
        "BITSTRING_INCOMPATIBLE",
        "翻译引擎无法加载 bitstring。",
        "在 Server 目录运行 python manage_packages.py doctor，检查引擎环境。",
        lambda t, l: (
            ("cannot import name 'bitstream'" in l and "bitstring" in l)
            or ("no module named 'bitstring'" in l)
        ),
    ),
    _rule(
        "API_QUOTA_EXCEEDED",
        "当前翻译服务账户余额不足或免费额度已用尽。",
        "请前往对应模型服务商控制台检查账户余额/额度，或在插件设置中切换其他可用的翻译服务。",
        lambda t, l: bool(
            re.search(r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*402\b", l)
            or "402 payment required" in l
            or _any(
                l,
                "insufficient_quota",
                "insufficient_balance",
                "account_overdue",
                "accessdenied.arrearage",
                '"arrearage"',
                "'arrearage'",
                "账户余额不足",
                "账号已欠费",
            )
            or ("1113" in l and "余额" in l)
        ),
    ),
    _rule(
        "API_QUEUE_TIMEOUT",
        "账号池排队超时，未能及时分配到可用账号。",
        "请稍后重试，或减少同时翻译的论文数量。",
        lambda _message, lower: "queue_timeout" in lower,
    ),
    _rule(
        "API_RATE_LIMIT",
        "模型服务商限制了这次请求（HTTP 429 / 限流）。",
        "先检查服务商额度。额度充足时，降低 QPS 或并行任务数后再试。",
        lambda t, l: bool(
            re.search(r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*429\b", l)
            or "429 too many requests" in l
            or "rate_limit_exceeded" in l
            or "ratelimiterror" in l
        ),
    ),
    _rule(
        "API_CONFIG_MISSING",
        "当前所选翻译服务缺少必填配置（如 API Key 或本地服务地址）。",
        "请在 Zotero 插件设置的「LLM API 配置」中补全对应服务的 API Key / URL，并确认已勾选「激活」。",
        lambda t, l: _any(
            l,
            "translateenginesettingerror",
            "api key is required",
            "auth key is required",
            "host is required",
        ),
    ),
    _rule(
        "API_AUTH_FAILED",
        "模型服务商拒绝了 API 认证。",
        "在「翻译服务配置」中核对当前服务商、API Key 和所选模型的权限。",
        lambda t, l: (
            "invalid_api_key" in l
            or "invalid api key" in l
            or "incorrect api key provided" in l
            or "401 unauthorized" in l
            or bool(
                re.search(r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*401\b", l)
            )
            or ("authentication_error" in l and ("api" in l or "key" in l or "token" in l))
        ),
    ),
    _rule(
        "API_CLIENT_RESTRICTED",
        "模型服务商限制了客户端类型，当前接口拒绝了翻译引擎的 SDK 请求。",
        "请在「翻译服务配置」中使用服务商明确允许 SDK 调用的 API 地址，并选择与该接口匹配的协议。",
        _client_access_restricted,
    ),
    _rule(
        "API_PROVIDER_OVERLOADED",
        "模型服务商暂时过载（HTTP 502），翻译未完成。",
        "请稍后重新翻译，并保持「跳过翻译缓存」关闭，以复用已缓存的译文。",
        lambda t, l: bool(
            re.search(
                r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*502\s*-\s*"
                r"our\s+servers\s+are\s+currently\s+overloaded\b",
                l,
            )
        ),
    ),
    _rule(
        "API_UPSTREAM_FAILED",
        "翻译服务的上游请求失败（HTTP 502），翻译未完成。",
        "请稍后重试，保持「跳过翻译缓存」关闭。若仍失败，请测试当前模型的连接或切换翻译服务。",
        lambda t, l: bool(re.search(
            r"\b(?:http|status(?:\s+code)?|error\s+code)\s*[:=]?\s*502\s*-\s*"
            r"upstream\s+request\s+failed\b", l,
        )),
    ),
    _rule(
        "API_GATEWAY_TIMEOUT",
        "翻译网关等待上游响应超时（HTTP 504），翻译未完成。",
        "请检查翻译服务和代理连接。恢复后用相同设置重试，保持「跳过翻译缓存」关闭，复用已缓存的译文。",
        lambda t, l: bool(re.search(
            r"\b(?:http(?:/\d(?:\.\d)?)?|status\s+code|error\s+code)\s*[:=]?\s*504\b", l,
        )),
    ),
    _rule(
        "API_SERVICE_UNAVAILABLE",
        "翻译服务暂时不可用（HTTP 503），翻译未完成。",
        "请检查翻译服务是否可用。稍后用相同设置重试，保持「跳过翻译缓存」关闭，复用已缓存的译文。",
        lambda t, l: bool(re.search(
            r"\b(?:http(?:/\d(?:\.\d)?)?|status\s+code|error\s+code)\s*[:=]?\s*503\b", l,
        )),
    ),
    _rule(
        "API_MODEL_NOT_FOUND",
        "所填写的模型名称不存在，或当前账号无权调用该模型。",
        "请在「LLM API 配置」中核对模型名称拼写（可在编辑弹窗点击「获取模型列表」或「测试连接」验证）。",
        lambda t, l: bool(
            _any(
                l,
                "model_not_found",
                "model not exist",
                "does not exist or you do not have access to it",
                "not supported for generatecontent",
            )
            or re.search(r"\bthe model [`'\"]?[a-z0-9._:/-]+[`'\"]? does not exist\b", l)
            or re.search(r"\bmodel [`'\"]?[a-z0-9._:/-]+[`'\"]? is not (?:found|supported|available)\b", l)
        ),
    ),
    _rule(
        "API_ENDPOINT_INVALID",
        "翻译接口地址（Base URL）格式不正确或返回了非 API 网页。",
        "请检查「LLM API 配置」中的 Base URL（通常以 /v1 结尾，不要填写控制台网页链接，末尾也不要多加 /chat/completions）。",
        lambda t, l: bool(
            ("<!doctype html" in l or "<html" in l)
            and _any(l, "404", "405", "json", "openai", "httpx", "api")
            or ("405 method not allowed" in l and _any(l, "http", "openai", "api", "post"))
            or ("unsupportedprotocol" in l and _any(l, "http://", "https://"))
        ),
    ),
    _rule(
        "API_CONTENT_FILTERED",
        "文档中部分段落触发了模型服务商的内容安全审核。",
        "可尝试在插件设置中切换其他翻译服务或模型（如本地模型或其他服务商）后重新翻译。",
        lambda t, l: _any(
            l,
            "contentfiltererror",
            "content_filter",
            "data_inspection_failed",
            "包含不安全或敏感内容",
        ),
    ),
    _rule(
        "LOCAL_SERVICE_UNREACHABLE",
        "无法连接本地模型服务（如 Ollama / XInference 未启动）。",
        "请确认本地 Ollama 或推理服务已在后台启动，且端口与「LLM API 配置」中的 Base URL 一致。",
        lambda t, l: (
            _any(l, "11434", "ollama", "9997", "xinference")
            and _any(
                l,
                "connection refused",
                "connecterror",
                "failed to establish a new connection",
                "winerror 10061",
                "actively refused",
            )
        ),
    ),
    _rule(
        "NETWORK_CONNECTION_FAILED",
        "连接翻译服务或下载资源时网络中断（代理 / SSL / 连接超时）。",
        "若开启了系统代理或 VPN，请尝试切换规则或关闭代理后重试；国内首次运行建议保持镜像加速开启。",
        lambda t, l: _any(
            l,
            "sslerror",
            "sslcertverificationerror",
            "certificate_verify_failed",
            "proxyerror",
            "connecttimeout",
            "readtimeout",
            "apiconnectionerror",
            "apitimeouterror",
            "connection reset by peer",
            "remotedisconnected",
            "servernotavailableerror",
        ),
    ),
    _rule(
        "PDF_ALREADY_TRANSLATED",
        "这份 PDF 已经是翻译生成的文档，不能再次作为原文直接翻译。",
        "请在 Zotero 中选中原始外文 PDF 附件后再执行翻译。",
        lambda t, l: _any(
            l,
            "inputfilegeneratedbybabeldocerror",
            "input file must be an original pdf",
            "generated by babeldoc",
        ),
    ),
    _rule(
        "PDF_RESOURCE_LIMIT",
        "这份 PDF 内部对象或页面结构过于复杂，超出了引擎解析资源上限。",
        "建议先用 PDF 阅读器「打印为新 PDF」重新保存，或拆分为较短分卷后再翻译。",
        lambda t, l: "parserresourcelimiterror" in l,
    ),
    _rule(
        "PDF_ENCRYPTED_OR_CORRUPTED",
        "这份 PDF 受密码保护、文件结构已损坏或包含引擎不支持的语法。",
        "请先解除 PDF 密码限制，或用阅读器重新打印/导出为标准 PDF 文件后再试。",
        lambda t, l: _any(
            l,
            "filenotdecryptederror",
            "file has not been decrypted",
            "pdfreaderror",
            "emptyfileerror",
            "filedataerror",
            "cannot open broken document",
            "eof marker not found",
            "unsupportedoperatorerror",
            "tokenizererror",
            "pdftypeerror",
            "pdfexception",
        ),
    ),
    _rule(
        "PDF_UNREADABLE_TEXT",
        "这份 PDF 的文字无法提取。",
        "请换一份可选中文字的 PDF，或先做 OCR 再翻译。",
        lambda t, l: _any(
            l,
            "scannedpdferror",
            "extracttexterror",
            "too many cid chars",
            "contains no graphs",
            "no extractable text",
            "scanned pdf",
            "no text layer",
            "without text layer",
            "没有可提取的文本",
        ),
    ),
    _rule(
        "DISK_OR_FILE_LOCKED",
        "无法写入翻译结果文件（磁盘空间不足或文件正被其他程序占用）。",
        "请先关闭外部 PDF 阅读器中打开的同名文件，并检查磁盘剩余空间后重试。",
        lambda t, l: _any(
            l,
            "no space left on device",
            "enospc",
            "winerror 32",
            "另一个程序正在使用此文件",
            "being used by another process",
        ),
    ),
    _rule(
        "ENGINE_SUBPROCESS_CRASHED",
        "翻译引擎子进程意外崩溃或通信中断（常见于内存不足或安全软件拦截）。",
        "请先关闭部分占用内存的程序、检查杀毒软件是否拦截，或点击网页端「查看运行日志」定位原因。",
        lambda t, l: _any(
            l,
            "subprocesscrasherror",
            "ipcerror",
        ),
    ),
]


_MESSAGES = {rule["code"]: (rule["user"], rule["hint"]) for rule in ERROR_RULES}
_MESSAGES.update({
    "NO_TRANSLATED_TEXT": ("所选正文均未译出。", "请检查翻译服务和目标语言后重试。"),
    "NO_TRANSLATABLE_CONTENT": ("所选页面没有可翻译正文。", "请检查页码范围和 PDF 的文字层。"),
    "TRANSLATION_REPORT_INVALID": (
        "翻译引擎没有提供有效的翻译报告。",
        "请核对 Next 和 BabelDOC 是否为配套版本。",
    ),
    "UNKNOWN_ERROR": ("", ""),
})


def error_info(code: str, *, rate_limit=None) -> dict:
    user, hint = _MESSAGES[code]
    if code == "API_RATE_LIMIT" and isinstance(rate_limit, dict):
        requests, window, unit = (rate_limit.get(k) for k in ("requests", "window", "unit"))
        if (all(type(n) is int and 0 < n < 10**15 for n in (requests, window))
                and unit in ("minute", "second")):
            label = "分钟" if unit == "minute" else "秒"
            period = label if window == 1 else f" {window} {label}"
            setting = "每分钟请求上限（RPM）" if unit == "minute" else "每秒请求数（QPS）"
            return {
                "errorCode": code,
                "userMessage": f"已达到模型服务商的请求上限（HTTP 429），每{period}最多 {requests} 次请求。",
                "hint": f"请按服务商限制调整{setting}，减少并行任务后重试。",
                "rateLimit": {"requests": requests, "window": window, "unit": unit},
            }
    return {"errorCode": code, "userMessage": user, "hint": hint}


def classify_error_message(message: Optional[str]) -> dict:
    text = str(message or "").strip()
    lower = text.lower()
    for rule in ERROR_RULES:
        if rule["match"](text, lower):
            if rule["code"] == "API_RATE_LIMIT" and (match := _REQUEST_WINDOW_RE.search(lower)):
                return error_info(rule["code"], rate_limit={
                    "requests": int(match[1]), "window": int(match[2]), "unit": match[3],
                })
            return error_info(rule["code"])
    return error_info("UNKNOWN_ERROR")


def classify_error_blob(blob: Optional[str]) -> dict:
    """从多行引擎日志中提取最相关的一条用户提示。

    优先从最后几行真实错误往前匹配，自动跳过中间已恢复的 tenacity 重试日志，
    避免前半段临时 429 重试干扰最终死因判断。
    """
    if not blob:
        return classify_error_message(None)
    interesting = []
    for raw in str(blob).splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith(("File ", "Traceback", "return ", "raise ")):
            continue
        if "site-packages" in line and ".py" in line:
            continue
        if _RETRY_NOISE_RE.search(line):
            continue
        if ("━" in line or "█" in line) and "error" not in line.lower():
            continue
        interesting.append(line)

    tail = interesting[-25:]
    for i in range(len(tail) - 1, -1, -1):
        info = classify_error_message(tail[i])
        if info["errorCode"] == "API_RATE_LIMIT" and "rateLimit" not in info:
            # Rich may wrap the limit. Never borrow a window from an earlier retry.
            return classify_error_message("\n".join(tail[i:]))
        if info["errorCode"] != "UNKNOWN_ERROR":
            return info
    # Rich may wrap the provider's message over multiple lines.
    return classify_error_message("\n".join(tail))


def _default_unknown_ledger_path(log_dir: Optional[str] = None) -> str:
    if log_dir:
        base = os.path.abspath(log_dir)
    else:
        server_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        base = os.path.join(server_root, "logs")
    return os.path.join(base, "unknown_errors.json")


_LEDGER_FIELDS = (
    "fingerprint", "count", "firstSeen", "lastSeen", "engine", "service", "errorType", "exitCode",
)


def _read_ledger(path):
    try:
        with open(path, encoding="utf-8") as stream:
            entries = json.load(stream)
    except FileNotFoundError:
        return []
    if not isinstance(entries, list) or any(not isinstance(item, dict) for item in entries):
        raise ValueError("未知错误统计文件格式无效。")
    # Older releases kept a text sample. Do not export or re-persist it.
    return [{key: item[key] for key in _LEDGER_FIELDS if key in item} for item in entries]


def record_unknown_error(
    blob: Optional[str],
    *,
    engine: str = "",
    service: str = "",
    error_type: str = "",
    exit_code: Optional[int] = None,
    log_dir: Optional[str] = None,
) -> str:
    """Aggregate unknown errors by fingerprint without storing exception text."""
    fingerprint = compute_error_fingerprint(blob)
    if fingerprint == "00000000":
        return fingerprint
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    path = _default_unknown_ledger_path(log_dir)
    with _LEDGER_LOCK:
        entries = _read_ledger(path)
        entry = next((item for item in entries if item["fingerprint"] == fingerprint), None)
        if entry is None:
            entry = {"fingerprint": fingerprint, "count": 0, "firstSeen": now}
            entries.append(entry)
        entry.update(count=entry["count"] + 1, lastSeen=now, engine=engine, service=service,
                     errorType=error_type, exitCode=exit_code)
        entries.sort(key=lambda item: (item["count"], item["lastSeen"]), reverse=True)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with tempfile.TemporaryDirectory(dir=os.path.dirname(path)) as work:
            tmp = Path(work, "unknown_errors.json")
            tmp.write_text(json.dumps(entries[:_MAX_UNKNOWN_ENTRIES], ensure_ascii=False, indent=2),
                           encoding="utf-8")
            os.replace(tmp, path)
    return fingerprint


def read_unknown_errors(log_dir: Optional[str] = None, limit: int = 15) -> list[dict]:
    """Keep the public sample field as an identifier, never an exception body."""
    with _LEDGER_LOCK:
        entries = _read_ledger(_default_unknown_ledger_path(log_dir))[:limit]
    return [dict(item, sample=f"#{item['fingerprint']}") for item in entries]
