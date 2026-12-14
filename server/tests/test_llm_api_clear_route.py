import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import toml

import server
from utils.task_manager import TaskManager


class LlmApiClearRouteTests(unittest.TestCase):
    def setUp(self):
        self.output = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(server, "output_folder", self.output))
        self.enterContext(patch.object(server, "task_manager", TaskManager()))
        options = SimpleNamespace(
            enable_venv=False,
            port=0,
            max_concurrent_jobs=1,
            max_pending_jobs=1,
            wenyi_data_dir=Path(self.output) / "wenyi",
        )
        self.translator = server.PDFTranslator(options)
        self.legacy = Path(self.output) / "config.json"
        self.next = Path(self.output) / "config.toml"
        self.enterContext(
            patch.object(
                server,
                "config_path",
                {
                    server.pdf2zh: self.legacy,
                    server.pdf2zh_next: self.next,
                },
            )
        )

    def clear(self, service="deepseek", **fields):
        with self.translator.app.test_client() as client:
            return client.post(
                "/api/llm-api/clear", json={"service": service, **fields}
            )

    def test_custom_protocols_do_not_own_shared_provider_or_adapter_credentials(self):
        legacy = {
            "translators": [
                {"name": "groq", "envs": {"GROQ_API_KEY": "legacy-builtin"}},
                {
                    "name": "openailiked",
                    "envs": {"OPENAILIKED_API_KEY": "legacy-adapter"},
                },
            ]
        }
        current = {
            "groq_detail": {"groq_api_key": "next-builtin"},
            "openaicompatible_detail": {"openai_compatible_api_key": "next-adapter"},
        }
        self.legacy.write_text(json.dumps(legacy), encoding="utf-8")
        self.next.write_text(toml.dumps(current), encoding="utf-8")
        original = self.legacy.read_bytes(), self.next.read_bytes()
        for protocol in ("anthropic-messages", "openai-responses", "openai-compatible"):
            with self.subTest(protocol=protocol):
                config = server.Config(
                    {
                        "engine": server.pdf2zh_next,
                        "service": "groq",
                        "llm_api": {
                            "apiType": protocol,
                            "configMode": "replace",
                            "apiUrl": "https://gateway.test/v1",
                            "apiKey": "job-only",
                            "model": "test-model",
                        },
                    }
                )
                with config.runtime_config_file(self.next) as runtime:
                    settings = toml.load(runtime)
                    self.assertEqual(settings["groq_detail"], current["groq_detail"])
                    self.assertEqual(
                        settings["openaicompatible_detail"][
                            "openai_compatible_api_key"
                        ],
                        "job-only",
                    )
                response = self.clear("groq", apiType=protocol)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json["cleared"], [])
                self.assertEqual(
                    (self.legacy.read_bytes(), self.next.read_bytes()), original
                )

        # Requests without a custom protocol still address the built-in service.
        response = self.clear("groq")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["cleared"], [server.pdf2zh, server.pdf2zh_next])
        legacy["translators"][0]["envs"]["GROQ_API_KEY"] = ""
        current["groq_detail"]["groq_api_key"] = "null"
        self.assertEqual(json.loads(self.legacy.read_text(encoding="utf-8")), legacy)
        self.assertEqual(toml.load(str(self.next)), current)

    def test_unknown_protocol_cannot_fall_back_to_builtin_cleanup(self):
        original = '[groq_detail]\ngroq_api_key = "fixture"\n'
        self.next.write_text(original, encoding="utf-8")
        for protocol in ("unknown-protocol", {"apiKey": "private-example"}):
            with self.subTest(protocol=protocol):
                response = self.clear("groq", apiType=protocol)
                self.assertEqual(response.status_code, 400)
                self.assertNotIn("private-example", response.get_data(as_text=True))
                self.assertEqual(self.next.read_text(encoding="utf-8"), original)

    def test_parse_failure_preserves_config_and_does_not_log_its_content(self):
        self.legacy.write_text(
            json.dumps(
                {
                    "translators": [
                        {
                            "name": "deepseek",
                            "envs": {"DEEPSEEK_API_KEY": "sample"},
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        private = "fixture-value-that-must-not-be-logged"
        invalid = f"[deepseek_detail]\ndeepseek_api_key = {private}\n"
        self.next.write_text(invalid, encoding="utf-8")
        with self.assertLogs(server.logger, level="ERROR") as capture:
            response = self.clear()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json["status"], "error")
        self.assertEqual(response.json["failed"], [server.pdf2zh_next])
        self.assertEqual(response.json["cleared"], [server.pdf2zh])
        self.assertNotIn(private, response.get_data(as_text=True))
        self.assertEqual(self.next.read_text(encoding="utf-8"), invalid)
        env = json.loads(self.legacy.read_text(encoding="utf-8"))["translators"][0][
            "envs"
        ]
        self.assertEqual(env["DEEPSEEK_API_KEY"], "")
        self.assertNotIn(private, "\n".join(capture.output))

    def test_replace_failure_preserves_original_and_removes_temporary_file(self):
        self.next.write_text(
            '[deepseek_detail]\ndeepseek_api_key = "sample"\n', encoding="utf-8"
        )
        before = self.next.read_bytes()
        files = set(self.next.parent.iterdir())
        with patch(
            "utils.config.os.replace",
            side_effect=PermissionError("fixture replace failure"),
        ):
            response = self.clear()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json["failed"], [server.pdf2zh_next])
        self.assertEqual(response.json["cleared"], [])
        self.assertEqual(self.next.read_bytes(), before)
        self.assertEqual(set(self.next.parent.iterdir()), files)

    def test_concurrent_deletions_do_not_restore_another_credential(self):
        self.next.write_text(
            toml.dumps(
                {
                    "deepseek_detail": {"deepseek_api_key": "first"},
                    "openai_detail": {"openai_api_key": "second"},
                    "translation": {"lang_out": "zh-CN"},
                }
            ),
            encoding="utf-8",
        )
        replace = os.replace
        first_ready = threading.Event()
        second_done = threading.Event()

        def overlap(source, target):
            if not first_ready.is_set():
                first_ready.set()
                # Allow a concurrent request to finish before this stale write.
                second_done.wait(1)
            replace(source, target)

        with (
            patch("utils.config.os.replace", side_effect=overlap),
            ThreadPoolExecutor(2) as pool,
        ):
            first = pool.submit(self.clear, "deepseek")
            self.assertTrue(first_ready.wait(5))
            second = pool.submit(self.clear, "openai")
            second.add_done_callback(lambda _: second_done.set())
            for request in (first, second):
                self.assertEqual(request.result(timeout=5).status_code, 200)
        saved = toml.load(str(self.next))
        self.assertEqual(saved["deepseek_detail"]["deepseek_api_key"], "null")
        self.assertEqual(saved["openai_detail"]["openai_api_key"], "null")
        self.assertEqual(saved["translation"], {"lang_out": "zh-CN"})

    def test_unreadable_configuration_is_not_treated_as_absent(self):
        self.next.write_text(
            '[deepseek_detail]\ndeepseek_api_key = "sample"\n', encoding="utf-8"
        )
        real_open = open

        def inaccessible(path, *args, **kwargs):
            if path == self.next:
                raise PermissionError("inaccessible configuration")
            return real_open(path, *args, **kwargs)

        # Permission errors can make existence checks report a missing file.
        with (
            patch("os.path.exists", return_value=False),
            patch("builtins.open", inaccessible),
        ):
            response = self.clear()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json["failed"], [server.pdf2zh_next])

    def test_service_must_be_a_name_without_echoing_nested_data(self):
        response = self.clear({"apiKey": "private-example"})
        self.assertEqual(response.status_code, 400)
        self.assertNotIn("private-example", response.get_data(as_text=True))

    def test_invalid_legacy_json_does_not_prevent_clearing_next(self):
        self.legacy.write_text("invalid json", encoding="utf-8")
        self.next.write_text(
            '[deepseek_detail]\ndeepseek_api_key = "sample"\n', encoding="utf-8"
        )
        response = self.clear()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json["status"], "error")
        self.assertEqual(response.json["cleared"], [server.pdf2zh_next])
        self.assertEqual(response.json["failed"], [server.pdf2zh])
        self.assertEqual(
            toml.load(str(self.next))["deepseek_detail"]["deepseek_api_key"], "null"
        )

    def test_reports_success_when_no_configuration_write_fails(self):
        response = self.clear()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["status"], "success")
        self.assertEqual(response.json["cleared"], [])


if __name__ == "__main__":
    unittest.main()
