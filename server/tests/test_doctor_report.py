import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from utils.doctor_service import run_server_doctor, task_diagnostic_report, _tail_log_lines
from utils.port_discovery import clear_port_discovery, resolve_server_port, write_port_discovery
from utils.server_prefs import (
    clamp_max_concurrent_jobs, load_server_prefs, save_server_prefs, server_prefs_path,
)


class ServerSettingsTests(unittest.TestCase):
    def test_launcher_only_reuses_its_own_version(self):
        running = {8891: "4.2.4"}
        options = dict(
            reuse_running=True, reuse_version="4.2.6",
            available_fn=lambda _host, port: port not in running,
            probe_fn=running.get, port_pool=(8890, 8891, 8892),
        )
        self.assertEqual(resolve_server_port(8891, **options), ("fallback", 8890, None))
        self.assertEqual(resolve_server_port(8891, explicit_port=True, **options),
                         ("conflict", 8891, None))
        running[8892] = "4.2.6"
        self.assertEqual(resolve_server_port(8891, **options), ("reuse", 8892, "4.2.6"))
        running[8891] = "4.2.6"
        self.assertEqual(resolve_server_port(8891, explicit_port=True, **options),
                         ("reuse", 8891, "4.2.6"))

    def test_port_resolution_preserves_explicit_port_and_reuses_running_server(self):
        def available(_host, port):
            return port == 8892

        self.assertEqual(resolve_server_port(8890, explicit_port=True, available_fn=available),
                         ("conflict", 8890, None))
        self.assertEqual(resolve_server_port(8890, available_fn=available), ("fallback", 8892, None))
        self.assertEqual(resolve_server_port(8892, available_fn=available), ("bind", 8892, None))
        self.assertEqual(resolve_server_port(
            8890, available_fn=available, reuse_running=True,
            probe_fn=lambda port: "4.2.0" if port == 8891 else None,
        ), ("reuse", 8891, "4.2.0"))
        with patch("utils.port_discovery.pick_ephemeral_port", return_value=61000):
            self.assertEqual(resolve_server_port(8890, available_fn=lambda *_: False),
                             ("ephemeral", 61000, None))

    def test_only_the_current_owner_can_remove_discovery_file(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root, "server-port.json")
            write_port_discovery(8892, host="0.0.0.0", version="4.2.0", path=path)
            data = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(data["url"], "http://127.0.0.1:8892")
            self.assertEqual(data["version"], "4.2.0")
            self.assertFalse(clear_port_discovery(pid=os.getpid() + 1, path=path))
            self.assertTrue(clear_port_discovery(path=path))
            self.assertFalse(path.exists())

    def test_settings_keep_existing_keys_and_surface_failed_updates(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(load_server_prefs(root), {})
            save_server_prefs(root, {"other": "保留"})
            save_server_prefs(root, {"max_concurrent_jobs": 2})
            self.assertEqual(load_server_prefs(root), {"other": "保留", "max_concurrent_jobs": 2})
            with patch("utils.server_prefs.os.replace", side_effect=PermissionError):
                with self.assertRaises(PermissionError):
                    save_server_prefs(root, {"max_concurrent_jobs": 4})
            self.assertEqual(load_server_prefs(root)["max_concurrent_jobs"], 2)
            server_prefs_path(root).write_text("[", encoding="utf-8")
            with self.assertRaises(json.JSONDecodeError):
                save_server_prefs(root, {"max_concurrent_jobs": 1})
            self.assertEqual(server_prefs_path(root).read_text(encoding="utf-8"), "[")
        for value in (0, 9, False, 1.5):
            with self.assertRaisesRegex(ValueError, "max_concurrent_jobs"):
                clamp_max_concurrent_jobs(value)


class DoctorReportTests(unittest.TestCase):
    def test_english_diagnostics_keep_raw_evidence_and_redaction(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch('utils.doctor_service.active_log_file', return_value=''), \
                patch('utils.doctor_service.find_existing_environment', return_value=None):
            data = run_server_doctor(
                root_path=directory, args=SimpleNamespace(enable_venv=True),
                server_version='test', output_folder=directory, config_folder=directory,
                recent_failures=[{'taskId': 'a', 'error': 'offline'}],
                task_log_reader=lambda _: ['原始日志', 'Authorization: Bearer ' + 'x' * 24], lang='en',
            )
            self.assertIn('Task ID: a', data['reportText'])
            self.assertIn('原始日志', data['reportText'])
            self.assertNotIn('x' * 24, data['reportText'])
            self.assertIn('Read/write', data['directories'][0]['detail'])
            self.assertIn('Output directory', data['directories'][0]['name'])
            self.assertIn('first use', data['engines'][0]['detail'])
            self.assertNotRegex(data['reportText'].replace('原始日志', ''), r'[\u4e00-\u9fff]')

    def test_report_includes_source_page_numbers_and_classified_error(self):
        report = task_diagnostic_report({
            "taskId": "old", "errorCode": "NO_TRANSLATED_TEXT",
            "quality": {"outcome": "untranslated", "translated": 0, "unresolved": 2, "pages": [2, 5]},
        }, [])
        self.assertIn("NO_TRANSLATED_TEXT", report)
        self.assertIn("原文页码: 2, 5", report)

    def test_failure_context_survives_polling_and_is_task_scoped(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory); log=root/'server.log'
            log.write_text('ERROR diagnostic start\n' + '\n'.join('HTTP GET /api/doctor -> 200 (1 ms)' for _ in range(100)))
            tasks=[{'taskId':'a','error':'missing dual','config':{'noDual':False}}, {'taskId':'b','error':'quota'}]
            logs={'a':['Traceback (most recent call last):','ValueError: original engine cause'], 'b':['HTTP 402 balance exhausted']}
            with patch('utils.doctor_service.active_log_file',return_value=str(log)):
                report=run_server_doctor(root_path=directory,args=SimpleNamespace(enable_venv=False),server_version='4.2.0',output_folder=directory,config_folder=directory,recent_failures=tasks,task_log_reader=lambda task_id:logs[task_id])['reportText']
            self.assertLess(report.index('ValueError: original engine cause'),report.index('[目录检查]'))
            self.assertIn('任务 ID: b',report)
            self.assertNotIn('GET /api/doctor',report)
            self.assertEqual(_tail_log_lines(str(log)),['ERROR diagnostic start'])

    def test_task_export_does_not_include_other_configuration_or_credentials(self):
        secret='sk-' + 'a' * 20  # Synthetic credential for redaction tests.
        report=task_diagnostic_report({'taskId':'x','fileName':f'api_key={secret}', 'config':{'apiKey':secret,'noDual':True}}, [f'Authorization: Bearer {secret}', 'https://user:password123@host.test/v1?api_key='+secret])
        self.assertNotIn(secret,report)
        self.assertNotIn('password123',report)
        self.assertIn('noDual: True',report)
        self.assertNotIn('apiKey:',report)

    def test_missing_logs_are_not_replaced_with_error_summary(self):
        report=task_diagnostic_report({'taskId':'old','error':'old summary'},[])
        self.assertIn('原始日志已不可用',report)
        self.assertEqual(report.count('old summary'),1)

    def test_tail_limit_is_explicit(self):
        report=task_diagnostic_report({'taskId':'long'},[f'line {i}' for i in range(200)])
        self.assertNotIn('\nline 0\n',report)
        self.assertIn('\nline 199\n',report)
        self.assertIn('最近最多 160 行',report)
