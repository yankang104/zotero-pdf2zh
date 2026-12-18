"""Real issue-derived error explanations and conservative non-matches."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from utils.error_catalog import (
    ERROR_RULES, classify_error_message, classify_error_blob, error_info,
    read_unknown_errors, record_unknown_error,
)


class ErrorCatalogTests(unittest.TestCase):
    def test_gateway_timeout_from_translation_engine_is_not_a_retry_or_quota_error(self):
        retry = 'WARNING Translation request failed (503). Retrying in 1.2 seconds.\n'
        retry += 'WARNING HTTP 504 Gateway Timeout. Retrying in 4.3 seconds.\n'
        self.assertEqual(classify_error_blob(retry)['errorCode'], 'UNKNOWN_ERROR')
        for terminal in (
            'ERROR:pdf2zh_next.high_level:Error details: Error code: 504 - '
            '连接上游时多次失败或超时，本次自动重试已停止。此错误不代表账号额度耗尽。',
            'Babeldoc translation error: Error code: 504 -\n   Gateway Timeout',
            'HTTP 504 Gateway Time-out',
        ):
            with self.subTest(terminal=terminal):
                failure = classify_error_blob(retry + terminal)
                self.assertEqual(failure['errorCode'], 'API_GATEWAY_TIMEOUT')
                self.assertIn('504', failure['userMessage'])
                self.assertIn('跳过翻译缓存', failure['hint'])
        self.assertEqual(classify_error_blob(retry + 'HTTP 401 Unauthorized')['errorCode'], 'API_AUTH_FAILED')

    def test_gateway_unavailable_is_distinct_from_pool_queue_timeout(self):
        for terminal in ('Error code: 503 - no_available_account', 'HTTP 503 Service Unavailable'):
            self.assertEqual(classify_error_blob(terminal)['errorCode'], 'API_SERVICE_UNAVAILABLE')
        self.assertEqual(classify_error_blob('Error code: 503 - queue_timeout')['errorCode'], 'API_QUEUE_TIMEOUT')

    def test_pool_queue_timeout_explains_how_to_reduce_contention(self):
        failure = classify_error_blob('Error code: 503 - queue_timeout')
        self.assertEqual(failure['errorCode'], 'API_QUEUE_TIMEOUT')
        self.assertIn('稍后重试', failure['hint'])
        self.assertIn('减少', failure['hint'])

    def test_report_and_historical_codes_have_stable_descriptions(self):
        self.assertEqual(error_info("TRANSLATION_REPORT_INVALID"), {
            "errorCode": "TRANSLATION_REPORT_INVALID",
            "userMessage": "翻译引擎没有提供有效的翻译报告。",
            "hint": "请核对 Next 和 BabelDOC 是否为配套版本。",
        })
        for code in ("NO_TRANSLATABLE_CONTENT", "NO_TRANSLATED_TEXT",
                     "API_CLIENT_RESTRICTED", "API_PROVIDER_OVERLOADED"):
            self.assertTrue(error_info(code)["hint"])
        for rule in ERROR_RULES:
            self.assertEqual(error_info(rule["code"])["userMessage"], rule["user"])

    def test_fatal_error_takes_priority_over_previous_retries(self):
        self.assertEqual(
            classify_error_message("HTTP 429: insufficient_quota")["errorCode"],
            "API_QUOTA_EXCEEDED",
        )
        log = "WARNING: Retrying request after HTTP 429 in 1.0 seconds\n"
        self.assertEqual(classify_error_blob(log)["errorCode"], "UNKNOWN_ERROR")
        self.assertEqual(classify_error_blob(log + "FileNotDecryptedError")["errorCode"],
                         "PDF_ENCRYPTED_OR_CORRUPTED")

    def test_unexpected_rule_errors_propagate(self):
        with patch.dict(ERROR_RULES[0], match=lambda *_: 1 / 0):
            with self.assertRaises(ZeroDivisionError):
                classify_error_blob("sample error")

    def test_unknown_error_ledger_stores_only_fingerprints_and_metadata(self):
        with TemporaryDirectory() as root:
            path = Path(root, "unknown_errors.json")
            for step in (12, 43):
                fp = record_unknown_error(
                    f"Traceback:\n  File '/Users/alice/app.py'\nPrivate prompt at step {step}",
                    log_dir=root, engine="pdf2zh_next", error_type="RuntimeError", exit_code=1,
                )
            raw = path.read_text(encoding="utf-8")
            self.assertNotIn("Private prompt", raw)
            self.assertNotIn("alice", raw)
            rows = json.loads(raw)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["count"], 2)
            self.assertEqual(read_unknown_errors(root)[0]["fingerprint"], fp)
            rows[0]["sample"] = "legacy private text"
            path.write_text(json.dumps(rows), encoding="utf-8")
            self.assertNotIn("legacy private text", str(read_unknown_errors(root)))
            record_unknown_error("new error", log_dir=root)
            self.assertNotIn("legacy private text", path.read_text(encoding="utf-8"))
            path.write_text("{", encoding="utf-8")
            with self.assertRaises(json.JSONDecodeError):
                record_unknown_error("new error", log_dir=root)
            self.assertEqual(path.read_text(encoding="utf-8"), "{")

    def test_bitstring_5_import_regression_issue_366(self):
        result = classify_error_blob(
            'File ".../pdf_creater.py", line 16, in <module>\n'
            '    from bitstring import BitStream\n'
            "ImportError: cannot import name 'BitStream' from 'bitstring'\n"
        )
        self.assertEqual(result["errorCode"], "BITSTRING_INCOMPATIBLE")
        self.assertIn("doctor", result["hint"])

    def test_http_429_and_explicit_key_errors(self):
        self.assertEqual(
            classify_error_message("Error: status code 429 - Too Many Requests")[
                "errorCode"
            ], "API_RATE_LIMIT",
        )
        self.assertEqual(
            classify_error_message("AuthenticationError: invalid_api_key")[
                "errorCode"
            ], "API_AUTH_FAILED",
        )

    def test_provider_429_preserves_only_explicit_request_windows(self):
        for text, requests, window, unit, description in (
            ("Error code: 429 - You have reached the request limit: maximum 12 requests in 1 minutes",
             12, 1, "minute", "每分钟最多 12 次请求"),
            ("RuntimeError: HTTP 429: maximum 3 requests in 15 seconds",
             3, 15, "second", "每 15 秒最多 3 次请求"),
            ("openai.RateLimitError: Error code: 429 - You have reached the request\n"
             "  limit: maximum 1 request in 2\n  minutes",
             1, 2, "minute", "每 2 分钟最多 1 次请求"),
        ):
            with self.subTest(text=text):
                result = classify_error_blob(text + " private-body sk-test-secret")
                self.assertEqual(result["errorCode"], "API_RATE_LIMIT")
                self.assertEqual(result.get("rateLimit"), {
                    "requests": requests, "window": window, "unit": unit,
                })
                self.assertIn(description, result["userMessage"])
                self.assertNotIn("private-body", str(result))
                self.assertNotIn("sk-test-secret", str(result))

    def test_generic_429_never_borrows_a_window_or_overrides_quota(self):
        generic = error_info("API_RATE_LIMIT")
        for text in (
            "HTTP 429: retry after 35 seconds",
            "HTTP 429: maximum 5000 tokens in 1 minute",
            "HTTP 429: maximum 1 request in 0 seconds",
            "HTTP 429: maximum 4 requests in 2 hours",
            "HTTP 429: maximum 12 requests in 1 minute\nHTTP 429: Too Many Requests",
        ):
            with self.subTest(text=text):
                self.assertEqual(classify_error_blob(text), generic)
        self.assertEqual(classify_error_blob(
            "HTTP 429: maximum 12 requests in 1 minute\nHTTP 429: insufficient_quota"
        ), error_info("API_QUOTA_EXCEEDED"))

    def test_client_restriction_in_wrapped_engine_log(self):
        result = classify_error_blob(
            "ERROR pdf2zh_next.high_level: Subprocess initialization error: Error code: 403 -\n"
            "                             本站仅支持编程\n"
            "                             客户端使用：Codex、Claude Code。\n"
            "                             Traceback (most recent call last):\n"
            '                             File ".../openai/_base_client.py", line 1248, in request\n'
            "                             openai.PermissionDeniedError: Error code: 403 -\n"
            "                             本站仅支持编程\n"
            "                             客户端使用：Codex、Claude Code。\n"
        )
        self.assertEqual(result["errorCode"], "API_CLIENT_RESTRICTED")
        self.assertIn("SDK", result["hint"])

    def test_client_restriction_in_plain_sdk_error(self):
        result = classify_error_message(
            "HTTP 403 - 脚本、SDK 直连和第三方聊天客户端暂不支持"
        )
        self.assertEqual(result["errorCode"], "API_CLIENT_RESTRICTED")

    def test_sdk_permission_error_with_explicit_client_restriction(self):
        result = classify_error_message(
            "openai.PermissionDeniedError: 本站仅支持编程客户端使用"
        )
        self.assertEqual(result["errorCode"], "API_CLIENT_RESTRICTED")

    def test_http_403_with_explicit_key_error_is_auth_failure(self):
        result = classify_error_message("Error code: 403 - invalid_api_key")
        self.assertEqual(result["errorCode"], "API_AUTH_FAILED")

    def test_provider_overload_in_missing_output_error(self):
        result = classify_error_blob(
            "翻译结果不完整。缺少文件：paper.no_watermark.zh-CN.mono.pdf。"
            "请先查看 Server 中的引擎日志。\n\n"
            "[引擎错误]\n"
            "ERROR:pdf2zh_next.high_level:Error type: BabeldocError\n"
            "ERROR:pdf2zh_next.high_level:Error details: Error code: 502 - "
            "Our servers are currently overloaded. Please try again later.\n"
        )
        self.assertEqual(result["errorCode"], "API_PROVIDER_OVERLOADED")
        self.assertIn("502", result["userMessage"])
        self.assertIn("跳过翻译缓存", result["hint"])

    def test_provider_overload_in_wrapped_engine_log(self):
        result = classify_error_blob(
            "progress_monitor handle translate_error: Error code: 502 - Our servers\n"
            "                             are currently overloaded. Please try again later."
        )
        self.assertEqual(result["errorCode"], "API_PROVIDER_OVERLOADED")

    def test_upstream_failure_in_wrapped_missing_output_error(self):
        result = classify_error_blob(
            '翻译结果不完整。缺少文件：paper.no_watermark.zh-CN.mono.pdf。\n'
            '[引擎错误]\nERROR:pdf2zh_next.high_level:Error type: BabeldocError\n'
            'Error details: Error code: 502 - Upstream request\n   failed high_level.py:769'
        )
        self.assertEqual(result['errorCode'], 'API_UPSTREAM_FAILED')
        self.assertIn('502', result['userMessage'])
        self.assertIn('跳过翻译缓存', result['hint'])

    def test_unrelated_errors_remain_unknown(self):
        for message in (
            "BabelDOC raised an exception",
            "some text mentions bitstring",
            "There are 429 figures in the PDF",
            "paper-504.pdf exited with status 1",
            "Translation request failed (504). Retrying in 4.2 seconds.",
            "503 references and 504 figures",
            "Connection timed out",
            "HTTP 502 Bad Gateway",
            "Upstream request failed",
            "Error code: 400 - Upstream request failed",
            "Our servers are currently overloaded. Please try again later.",
            "HTTP 403 Forbidden: You do not have access to this model.",
            "openai.PermissionDeniedError: Model access denied.",
            "服务商说明：本站仅支持编程客户端使用。",
        ):
            with self.subTest(message=message):
                self.assertEqual(
                    classify_error_message(message)["errorCode"], "UNKNOWN_ERROR"
                )


if __name__ == "__main__":
    unittest.main()
