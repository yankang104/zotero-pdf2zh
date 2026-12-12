"""Real issue-derived error explanations and conservative non-matches."""

import unittest
from utils.error_catalog import classify_error_message, classify_error_blob


class ErrorCatalogTests(unittest.TestCase):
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

    def test_unrelated_errors_remain_unknown(self):
        for message in (
            "BabelDOC raised an exception",
            "some text mentions bitstring",
            "There are 429 figures in the PDF",
            "Connection timed out",
            "HTTP 502 Bad Gateway",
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
