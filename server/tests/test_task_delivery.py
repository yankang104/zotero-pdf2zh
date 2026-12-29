import base64
from contextlib import closing
import io
import json
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Condition, Event
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import UUID, uuid4

import pymupdf
import server
from utils import execute
from pypdf import PdfWriter
from utils.task_manager import TaskManager


def sample_pdf():
    data = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=160, height=120)
    writer.write(data)
    return data.getvalue()


PDF = sample_pdf()


class TaskDeliveryTests(TestCase):
    def test_corrupt_pdf_never_becomes_a_successful_download(self):
        self.release.set()
        with patch.object(self, "result_bytes", b"%PDF-1.4\nnot a document\n%%EOF\n", create=True):
            task_id = self.submit().json["taskId"]
            self.wait_for_cleanup(1)
        task = self.client.get(f"/api/tasks/{task_id}").json["task"]
        self.assertEqual(task["state"], "failed")
        self.assertFalse(task.get("fileList"))
        self.assertFalse(list(Path(self.output).glob("job-*.pdf")))

    def test_engine_output_must_be_a_complete_readable_pdf(self):
        path = Path(self.output) / "invalid.pdf"
        for content in (b"not a PDF", PDF[:-12], b"%PDF-1.4\n%%EOF\n"):
            with self.subTest(size=len(content)):
                path.write_bytes(content)
                with self.assertRaisesRegex(RuntimeError, "invalid.pdf"):
                    self.translator._require_output_files([path])

    def setUp(self):
        self.output = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(server, "output_folder", self.output))
        self.enterContext(patch.object(server, "task_manager", TaskManager()))
        self.enterContext(patch.object(server.Config, "detect_saved_credential_reuse"))
        self.options = SimpleNamespace(
            enable_venv=False,
            port=8891,
            max_concurrent_jobs=1,
            max_pending_jobs=1,
            max_upload_mib=1,
        )
        self.translator = server.PDFTranslator(self.options)
        self.client = self.translator.app.test_client()
        self.started = []
        self.release = Event()
        self.cleaned = 0
        self.cleanup_changed = Condition()
        self.track_workers()
        self.addCleanup(self.release.set)
        self.translator._execute_translate_job = self.run_offline_translation

    def run_offline_translation(self, task_id, input_path, config, plan):
        self.started.append(task_id)
        if not self.release.wait(5):
            raise RuntimeError("test did not release the offline worker")
        root = config.output_dir
        result = Path(root) / "sample.zh.mono.pdf"
        result.write_bytes(getattr(self, "result_bytes", PDF))
        return self.translator._complete_job_files(task_id, [result], "done", config)

    def submit(self, *, request_id=None, filename="sample.pdf", pdf=PDF,
               engine="pdf2zh_next", route="/translate", asynchronous=True, **fields):
        headers = {"X-PDF2zh-Protocol": "accepted"} if asynchronous else {}
        if request_id is not None:
            headers["X-PDF2zh-Request-Id"] = request_id
        return self.client.post(
            route,
            headers=headers,
            json={
                "engine": engine,
                "next_service": "bing",
                "fileName": filename,
                "fileContent": base64.b64encode(pdf).decode("ascii"),
                "mono": True,
                "dual": False,
                **fields,
            },
        )

    def use_next_runtime(self, quality, *, error=None, supported=True):
        del self.translator._execute_translate_job
        self.options.enable_winexe = False
        source = Path(self.output, "config.toml")
        source.write_text("[translation]\n[pdf]\n", encoding="utf-8")
        self.enterContext(patch.dict(server.config_path, pdf2zh_next=str(source)))
        self.enterContext(patch("utils.execute.supports_translation_report", return_value=supported, create=True))
        self.commands = []
        self.launches = []

        def run(cmd, env, task_id, *size):
            self.launches.append((cmd, env))
            self.commands.append(cmd)
            job = Path(cmd[cmd.index("--output") + 1])
            for kind in ("mono", "dual"):
                if "--no-" + kind not in cmd:
                    (job / f"sample.no_watermark.zh-CN.{kind}.pdf").write_bytes(PDF)
            if error:
                raise error
            if "--translation-report" in cmd and quality is not None:
                report = Path(cmd[cmd.index("--translation-report") + 1])
                self.assertEqual(report, job / "translation-report.json")
                report.write_text(json.dumps(quality), encoding="utf-8")

        self.enterContext(patch.object(execute, "_execute_with_pipes", side_effect=run))
        self.enterContext(patch.object(execute, "_execute_with_pty", side_effect=run))

    def restart_record(self, task_id):
        manager = TaskManager()
        manager.use_database(Path(self.output, ".task-state", "8891.sqlite3"))
        return manager.get_task_record(task_id)

    def test_local_next_uses_standby_once_and_refills_even_after_handoff_failure(self):
        run_pipes = execute._execute_with_pipes
        self.use_next_runtime(None, supported=False)
        self.options.enable_venv = True
        self.translator.env_manager = SimpleNamespace(get_command_and_env=lambda command: (command, {}))
        warmup = self.translator.warmup = Mock()
        worker = Mock(stdout=io.BytesIO(), stderr=None)
        worker.wait.return_value = 0

        def take(command, environment):
            job = Path(command[command.index("--output") + 1])
            (job / "sample.no_watermark.zh-CN.mono.pdf").write_bytes(PDF)
            return worker

        warmup.standby.take.side_effect = take
        with patch.object(execute, "sys", SimpleNamespace(platform="win32", stdout=sys.stdout, stderr=sys.stderr)), \
                patch.object(execute, "_execute_with_pipes", run_pipes), \
                patch.object(execute.subprocess, "Popen") as launch:
            response = self.submit(asynchronous=False)
            self.assertEqual(response.json["status"], "success", response.json)
            warmup.wait_for_startup.assert_called_once()
            warmup.standby.take.assert_called_once()
            worker.wait.assert_called_once()
            warmup.standby.refill.assert_called_once()
            warmup.reset_mock()
            warmup.standby.take.side_effect = BrokenPipeError("standby handoff failed")
            response = self.submit(asynchronous=False)
            self.assertEqual(response.json["status"], "error", response.json)
            self.assertIn("standby handoff failed", response.json["message"])
            warmup.standby.take.assert_called_once()
            warmup.standby.refill.assert_called_once()
            launch.assert_not_called()

    def test_partial_translation_is_published_once_and_survives_restart(self):
        quality = dict(outcome="partial", translated=8, unresolved=2, pages=[2, 5])
        self.use_next_runtime(quality)
        with patch.object(server, "_readable_pdf", wraps=server._readable_pdf) as verify:
            task_id = self.submit().json["taskId"]
            self.wait_for_cleanup(1)
        task = self.client.get(f"/api/tasks/{task_id}").json["task"]
        self.assertEqual(task["state"], "succeeded", task)
        self.assertIn("--no-dual", self.commands[0])
        self.assertEqual(task["result"]["quality"], quality)
        self.assertEqual(task["quality"], quality)
        self.assertEqual(self.restart_record(task_id)["quality"], quality)
        self.assertEqual(verify.call_count, 1)
        self.assertEqual(len(list(Path(self.output).glob("job-*.pdf"))), 1)
        self.assertFalse(list(Path(self.output).rglob("translation-report.json")))

    def test_partial_cross_page_translation_remains_downloadable_without_complete_paragraphs(self):
        quality = dict(outcome="partial", translated=0, unresolved=2, pages=[1, 2])
        self.use_next_runtime(quality)
        task_id = self.submit().json["taskId"]
        self.wait_for_cleanup(1)
        task = self.client.get(f"/api/tasks/{task_id}").json["task"]
        self.assertEqual(task["state"], "succeeded", task)
        self.assertEqual(task["result"]["quality"], quality)
        restored = self.restart_record(task_id)
        self.assertEqual(restored["quality"], quality)
        filename, = restored["fileList"]
        with self.client.get(f"/translatedFile/{filename}") as download:
            self.assertEqual(download.status_code, 200)
            self.assertEqual(download.data, PDF)

    def test_sync_partial_sentence_keeps_the_source_page_without_complete_paragraphs(self):
        quality = dict(outcome="partial", translated=0, unresolved=1, pages=[2])
        self.use_next_runtime(quality)
        result = self.submit(asynchronous=False).json
        self.assertEqual(result["status"], "success", result)
        self.assertEqual(result["quality"], quality)
        self.assertEqual(len(result["fileList"]), 1)

    def test_undeliverable_quality_is_never_recovered_as_a_download(self):
        quality = dict(outcome="untranslated", translated=0, unresolved=2, pages=[1])
        self.use_next_runtime(quality)
        for n, code in enumerate(("NO_TRANSLATED_TEXT", "NO_TRANSLATABLE_CONTENT"), 1):
            task_id = self.submit().json["taskId"]
            self.wait_for_cleanup(n)
            task = self.client.get(f"/api/tasks/{task_id}").json["task"]
            for record in (task, self.restart_record(task_id)):
                self.assertEqual(record["state"], "failed")
                self.assertEqual(record["result"]["errorCode"], code)
                self.assertEqual(record["quality"], quality)
            self.assertFalse(list(Path(self.output).glob("job-*.pdf")))
            quality.update(outcome="no_content", unresolved=0, pages=[])
        response = self.submit(asynchronous=False)
        self.assertEqual(response.json["quality"], quality)
        self.assertEqual(response.json["errorCode"], "NO_TRANSLATABLE_CONTENT")

    def test_missing_promised_report_fails_without_publishing(self):
        self.use_next_runtime(None)
        response = self.submit(asynchronous=False)
        self.assertEqual(response.json["status"], "error")
        self.assertIn("translation-report.json", response.json["message"])
        self.assertFalse(list(Path(self.output).glob("job-*.pdf")))

    def test_missing_report_is_not_classified_from_previous_retries(self):
        self.use_next_runtime(None)
        with patch.object(server, "recent_engine_output", return_value="retrying HTTP 429"):
            task_id = self.submit().json["taskId"]
            self.wait_for_cleanup(1)
        self.assertEqual(self.restart_record(task_id)["result"]["errorCode"], "TRANSLATION_REPORT_INVALID")

    def test_translation_uses_one_output_plan_from_submission_to_delivery(self):
        self.use_next_runtime(None, supported=False)
        with patch.object(server, "plan_outputs", wraps=server.plan_outputs) as plan_outputs:
            response = self.submit(asynchronous=False, dual=True)
        self.assertEqual(response.json["status"], "success", response.json)
        self.assertEqual([self.translator.get_filetype(name) for name in response.json["fileList"]],
                         ["mono", "dual"])
        plan_outputs.assert_called_once()

    def test_task_output_types_match_delivered_files_for_each_operation(self):
        self.use_next_runtime(None, supported=False)
        with pymupdf.open() as document:
            for label in ("FIRST", "SECOND"):
                document.new_page(width=200, height=100).insert_text((20, 50), label)
            uploaded = document.tobytes()
        operations = (
            ("/translate", "sample.pdf", ["mono", "dual"]),
            ("/crop", "sample.pdf", ["origin-cut"]),
            ("/compare", "sample.TB_dual.pdf", ["compare"]),
            ("/crop-compare", "sample-dual-cut.pdf", ["crop-compare"]),
        )
        for count, (route, filename, expected) in enumerate(operations, start=1):
            with self.subTest(route=route):
                submission = self.submit(route=route, filename=filename, pdf=uploaded, dual=True)
                task_id = submission.json["taskId"]
                self.wait_for_cleanup(count)
                task = self.client.get(f"/api/tasks/{task_id}").json["task"]
                self.assertEqual(task["state"], "succeeded", task)
                delivered = [self.translator.get_filetype(name) for name in task["fileList"]]
                self.assertEqual(delivered, expected)
                self.assertEqual(self.restart_record(task_id)["fileList"], task["fileList"])
                self.assertEqual(task["config"]["outputTypes"], delivered)

    def test_comparison_reuses_uploaded_dual_and_cut_pages_without_translation(self):
        with pymupdf.open() as document:
            for label in ("FIRST", "SECOND"):
                document.new_page(width=200, height=100).insert_text((20, 50), label)
            uploaded = document.tobytes()
        with patch.object(self.translator, "translate_pdf_next") as next_engine:
            for route, filename in (("/compare", "sample.TB_dual.pdf"), ("/crop-compare", "sample-dual-cut.pdf")):
                response = self.submit(route=route, filename=filename, pdf=uploaded, asynchronous=False)
                self.assertEqual(response.json["status"], "success", response.json)
                self.assertEqual(self.translator.get_filetype(response.json["fileList"][0]), route[1:])
                with pymupdf.open(response.json["filePaths"][0]) as document:
                    self.assertEqual(len(document), 1)
                    self.assertLess(document[0].search_for("FIRST")[0].x0, document[0].search_for("SECOND")[0].x0)
            next_engine.assert_not_called()

    def test_standalone_compare_routes_use_only_the_requested_dual_layout(self):
        self.use_next_runtime(None)
        def crop(config, source, kind, target, product):
            self.assertTrue(config.dual_source_trans_first)
            Path(target).write_bytes(PDF)
        with patch.object(self.translator.cropper, "crop_pdf", side_effect=crop), \
                patch.object(self.translator.cropper, "pdf_dual_mode", side_effect=AssertionError("wrong layout")):
            for route in ("/compare", "/crop-compare"):
                response = self.submit(route=route, asynchronous=False, enhanceCompatibility=True)
                self.assertEqual(response.json["status"], "success", response.json)
                self.assertIn("--no-mono", self.commands[-1])
                self.assertNotIn("--translation-report", self.commands[-1])
                self.assertEqual("--use-alternating-pages-dual" in self.commands[-1], route == "/crop-compare")
        prior = set(Path(self.output).glob("job-*.pdf"))
        with patch.object(self.translator.cropper, "crop_pdf", side_effect=RuntimeError("bad crop")):
            response = self.submit(route="/crop-compare", asynchronous=False, dualMode="TB")
        self.assertEqual(response.json["status"], "error")
        self.assertEqual(len(set(Path(self.output).glob("job-*.pdf")) - prior), 1)

    def test_malformed_report_cannot_publish_or_persist_arbitrary_content(self):
        self.use_next_runtime(dict(outcome="complete", translated=1, unresolved=0, pages=[], prompt="private"))
        response = self.submit(asynchronous=False)
        self.assertEqual(response.json["status"], "error")
        self.assertFalse(list(Path(self.output).glob("job-*.pdf")))

    def test_unpaired_runtime_keeps_legacy_delivery_without_quality(self):
        self.use_next_runtime(None, supported=False)
        response = self.submit(asynchronous=False)
        self.assertEqual(response.json["status"], "success")
        self.assertNotIn("quality", response.json)
        self.assertNotIn("--translation-report", self.commands[0])

    def test_engine_error_takes_priority_and_only_its_code_is_stored(self):
        self.use_next_runtime(None, error=RuntimeError("HTTP 429 sk-fake-secret original-prompt"))
        task_id = self.submit().json["taskId"]
        self.wait_for_cleanup(1)
        task = self.client.get(f"/api/tasks/{task_id}").json["task"]
        for record in (task, self.restart_record(task_id)):
            self.assertEqual(record["result"]["errorCode"], "API_RATE_LIMIT")
            self.assertIn("QPS", record["result"]["hint"])
            self.assertNotIn("rateLimit", record["result"])
            self.assertNotIn("sk-fake-secret", str(record))
            self.assertNotIn("original-prompt", str(record))
            self.assertNotIn("quality", record)
        with closing(sqlite3.connect(Path(self.output, ".task-state", "8891.sqlite3"))) as con:
            raw, = con.execute("SELECT record FROM tasks WHERE id = ?", (task_id,)).fetchone()
        for forbidden in ("sk-fake-secret", "original-prompt", '"result"'):
            self.assertNotIn(forbidden, raw)
        self.assertFalse(list(Path(self.output).glob("job-*.pdf")))

    def test_provider_window_survives_process_failure_and_job_recovery(self):
        self.use_next_runtime(None, error=subprocess.CalledProcessError(
            1, ["pdf2zh_next", "--private-command"],
            stderr="RuntimeError: HTTP 429: maximum 12 requests in 1 minutes private-body",
        ))
        task_id = self.submit().json["taskId"]
        self.wait_for_cleanup(1)
        task = self.client.get(f"/api/tasks/{task_id}").json["task"]
        history = self.client.get("/api/history").json["history"][0]
        for record in (task, history, self.restart_record(task_id)):
            self.assertEqual(record["state"], "failed")
            self.assertEqual(record["result"]["errorCode"], "API_RATE_LIMIT")
            self.assertEqual(record["result"].get("rateLimit"), {
                "requests": 12, "window": 1, "unit": "minute",
            })
            self.assertIn("每分钟最多 12 次请求", record["error"])
            self.assertNotIn("private-command", str(record))
            self.assertNotIn("private-body", str(record))

    def test_gateway_timeout_survives_restart_without_the_subprocess_command(self):
        self.use_next_runtime(None, error=subprocess.CalledProcessError(
            1, ['table_runner.py', '--private-command'],
            stderr='Translation request failed (503). Retrying in 1.1 seconds.\n'
                   'ERROR:pdf2zh_next.high_level:Error details: Error code: 504 - '
                   '连接上游时多次失败或超时，本次自动重试已停止。private-body',
        ))
        task_id = self.submit().json['taskId']
        self.wait_for_cleanup(1)
        for record in (self.client.get(f'/api/tasks/{task_id}').json['task'],
                       self.client.get('/api/history').json['history'][0], self.restart_record(task_id)):
            self.assertEqual(record['state'], 'failed')
            self.assertEqual(record['result'].get('errorCode'), 'API_GATEWAY_TIMEOUT')
            self.assertIn('504', record['error'])
            self.assertNotIn('errorFingerprint', record['result'])
            for private in ('private-body', 'private-command', 'table_runner.py'):
                self.assertNotIn(private, str(record))
        self.assertFalse(list(Path(self.output).glob('job-*.pdf')))

    def test_upstream_failure_survives_restart_without_missing_file_noise(self):
        self.use_next_runtime(None, error=RuntimeError(
            '翻译结果不完整。缺少文件：paper.pdf。\n[引擎错误]\n'
            'Error code: 502 - Upstream request failed private-body'
        ))
        task_id = self.submit().json['taskId']
        self.wait_for_cleanup(1)
        for record in (self.client.get(f'/api/tasks/{task_id}').json['task'],
                       self.restart_record(task_id)):
            self.assertEqual(record['state'], 'failed')
            self.assertEqual(record['result']['errorCode'], 'API_UPSTREAM_FAILED')
            self.assertIn('502', record['error'])
            self.assertNotIn('private-body', str(record))
            self.assertNotIn('缺少文件', str(record))

    def test_quota_response_does_not_repeat_provider_body(self):
        self.use_next_runtime(None, error=RuntimeError("HTTP 429: insufficient_quota private-body"))
        response = self.submit(asynchronous=False).json
        self.assertEqual(response["errorCode"], "API_QUOTA_EXCEEDED")
        self.assertNotIn("rateLimit", response)
        self.assertNotIn("private-body", str(response))

    def test_next_outputs_and_recovery_after_postprocessing_failure(self):
        quality = dict(outcome="complete", translated=2, unresolved=0, pages=[])
        self.use_next_runtime(quality)
        def crop(config, source, kind, target, product):
            Path(target).write_bytes(PDF)
        def merge(source, target, **kwargs):
            Path(target).write_bytes(PDF)
        def convert(source, *modes):
            target = source.replace(".LR_dual.", ".TB_dual.")
            Path(target).write_bytes(PDF)
            return source, target
        self.enterContext(patch.object(self.translator.cropper, "crop_pdf", side_effect=crop))
        self.enterContext(patch.object(self.translator.cropper, "merge_pdf", side_effect=merge))
        self.enterContext(patch.object(self.translator.cropper, "pdf_dual_mode", side_effect=convert))
        for mode in ("LR", "TB"):
            for requested in (("mono",), ("dual",), ("mono_cut",), ("compare",),
                              ("dual", "dual_cut"), ("mono", "dual", "mono_cut", "dual_cut", "crop_compare", "compare")):
                with self.subTest(mode=mode, products=requested):
                    response = self.submit(asynchronous=False, dualMode=mode,
                                           **{name: name in requested for name in
                                              ("mono", "dual", "mono_cut", "dual_cut", "crop_compare", "compare")})
                    self.assertEqual(response.json["status"], "success", response.json)
                    self.assertEqual(response.json["quality"], quality)
                    cmd = self.commands[-1]
                    self.assertEqual("--no-dual" in cmd, set(requested) <= {"mono", "mono_cut"})
                    self.assertEqual("--no-mono" in cmd, not ({"mono", "mono_cut"} & set(requested)))
                    self.assertEqual("--use-alternating-pages-dual" in cmd, mode == "TB")
                    self.assertEqual([self.translator.get_filetype(f) for f in response.json["fileList"]],
                                     [key.replace("_", "-") for key in requested])
        before = set(Path(self.output).glob("job-*.pdf"))
        self.translator.cropper.crop_pdf.side_effect = RuntimeError("could not crop")
        response = self.submit(asynchronous=False, mono_cut=True)
        self.assertEqual(response.json["status"], "error")
        self.assertEqual(len(set(Path(self.output).glob("job-*.pdf")) - before), 1)

    def test_renamed_dual_recovered_after_crop_failure(self):
        self.use_next_runtime(dict(outcome='complete', translated=2, unresolved=0, pages=[]))

        def fail_crop(config, source, kind, target, product):
            # A partially written product is not a verified engine result.
            Path(target).write_bytes(PDF)
            raise RuntimeError('could not finish crop')

        with patch.object(self.translator.cropper, 'crop_pdf', side_effect=fail_crop) as crop:
            response = self.submit(asynchronous=False, mono=False, dual=False, dual_cut=True, dualMode='TB')
        self.assertEqual(response.json['status'], 'error')
        crop.assert_called_once()
        recovered = list(Path(self.output).glob('job-*.pdf'))
        self.assertEqual(len(recovered), 1)
        self.assertTrue(recovered[0].name.endswith('.TB_dual.pdf'))
        self.assertEqual(recovered[0].read_bytes(), PDF)

    def test_long_pdf_keeps_short_output_path_through_download(self):
        output = Path(self.output)
        expanded = output / ("mapped-" + "x" * 60)
        with patch.object(Path, "resolve", return_value=expanded):
            workspace = server._JobFiles(output)
        self.addCleanup(workspace.cleanup)
        self.assertEqual(workspace.directory.parent, output)
        name = "光纤 - " + "Diamond-Assisted Ring-Core Fiber " * 3 + "2022.no_watermark.zh-CN.mono.pdf"
        result = workspace.directory / name
        result.write_bytes(PDF)
        mapped_result = workspace.directory / ".." / workspace.directory.name / name
        with patch.object(Path, "resolve", lambda path: mapped_result if path == result else path):
            published, = workspace.publish([result])
        self.assertEqual(Path(published).parent, output)
        self.assertTrue(Path(published).name.endswith(name))
        with patch.object(server, "output_folder", str(output)):
            with self.client.get(f"/translatedFile/{Path(published).name}") as download:
                self.assertEqual(download.status_code, 200)
                self.assertEqual(download.data, PDF)

    def test_publication_rejects_another_jobs_result(self):
        workspace = server._JobFiles(self.output)
        self.addCleanup(workspace.cleanup)
        other = server._JobFiles(self.output)
        self.addCleanup(other.cleanup)
        result = other.directory / "sample.zh-CN.mono.pdf"
        result.write_bytes(PDF)
        with self.assertRaises(ValueError):
            workspace.publish([result])
        self.assertEqual(result.read_bytes(), PDF)

    def test_no_recovery_before_next_approves_the_output(self):
        workspace = server._JobFiles(self.output)
        self.addCleanup(workspace.cleanup)
        (workspace.directory / 'unverified.pdf').write_bytes(PDF)
        (workspace.directory / 'unverified.glossary.csv').write_text('source,target')
        workspace.preserve_outputs(save_glossary=True)
        self.assertFalse(list(Path(self.output).glob('job-*')))

    def test_recovery_uses_approved_paths_not_the_callers_mutable_list(self):
        workspace = server._JobFiles(self.output)
        self.addCleanup(workspace.cleanup)
        verified = workspace.directory / 'verified.pdf'
        unrelated = workspace.directory / 'unrelated.pdf'
        for path in (verified, unrelated):
            path.write_bytes(PDF)
        approved = [verified]
        workspace.allow_recovery(approved)
        approved.append(unrelated)
        renamed = verified.rename(workspace.directory / 'verified.TB_dual.pdf')
        workspace.replace_recovery_path(verified, renamed)
        workspace.preserve_outputs()
        self.assertTrue(unrelated.exists())
        self.assertEqual(len(list(Path(self.output).glob('job-*.TB_dual.pdf'))), 1)

    def track_workers(self):
        cleanup = server.PDFTranslator._cleanup_job_files

        def cleaned(config):
            cleanup(config)
            if config is not None:
                with self.cleanup_changed:
                    self.cleaned += 1
                    self.cleanup_changed.notify_all()

        self.translator._cleanup_job_files = cleaned

    def wait_for_cleanup(self, count):
        with self.cleanup_changed:
            self.assertTrue(self.cleanup_changed.wait_for(lambda: self.cleaned >= count, 5))

    def assert_cancelled(self, task_id):
        deadline = time.monotonic() + 3
        while True:
            task = self.client.get(f'/api/tasks/{task_id}').json['task']
            if task['finished'] or time.monotonic() >= deadline:
                self.assertEqual(task['state'], 'cancelled')
                return
            time.sleep(.01)

    def test_same_submission_returns_existing_task_and_rejects_a_different_payload(self):
        request_id = uuid4().hex
        try:
            first = self.submit(request_id=request_id)
            replay = self.submit(request_id=request_id)
            conflict = self.submit(request_id=request_id, filename="different.pdf")
        finally:
            self.release.set()
        task_ids = {
            response.json["taskId"] for response in (first, replay, conflict)
            if response.status_code == 200
        }
        self.wait_for_cleanup(len(task_ids))
        self.assertEqual(first.status_code, 200)
        self.assertEqual(replay.json["taskId"], first.json["taskId"])
        self.assertTrue(replay.json["canCancel"])
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.started, [first.json["taskId"]])

    def test_next_uses_server_uuid_with_an_opaque_client_submission_id(self):
        request_id = "Zotero_client_job_" + "z" * 16
        self.release.set()
        response = self.submit(request_id=request_id)
        self.assertEqual(response.status_code, 200, response.json)
        self.wait_for_cleanup(1)
        task_id = response.json["taskId"]
        self.assertEqual(str(UUID(task_id)), task_id)
        self.assertNotEqual(task_id, request_id)
        self.assertEqual(self.started, [task_id])

    def test_uncommitted_result_is_never_reported_succeeded(self):
        database = Path(self.output) / ".task-state" / "8891.sqlite3"
        with sqlite3.connect(database) as connection:
            connection.execute("""
                CREATE TRIGGER reject_success BEFORE UPDATE OF record ON tasks
                WHEN json_extract(NEW.record, '$.state') = 'succeeded'
                BEGIN SELECT RAISE(FAIL, 'simulated persistence failure'); END
            """)
        connection.close()
        self.release.set()
        task_id = self.submit().json["taskId"]
        self.wait_for_cleanup(1)
        state = self.client.get(f"/api/tasks/{task_id}").json["task"]["state"]
        self.assertEqual(state, "failed")
        self.assertEqual(len(list(Path(self.output).glob("job-*.pdf"))), 1)

    def test_sync_client_and_poll_agree_when_cancel_is_too_late_during_next_publication(self):
        client = self.translator.app.test_client()
        publish = self.translator._success_files_payload
        observed = []

        def cancel_after_publish(paths, config):
            payload = publish(paths, config)
            task_id = self.started[0]
            for _ in range(2):
                observed.append(client.post("/api/task/cancel", json={"taskId": task_id}).status_code)
            task = client.get(f"/api/tasks/{task_id}").json["task"]
            observed.append((task["state"], task["finished"]))
            return payload

        self.release.set()
        with patch.object(self.translator, "_success_files_payload", cancel_after_publish):
            response = self.submit(asynchronous=False)
        self.assertEqual(observed, [409, 409, ("running", False)])
        self.assertEqual(response.json["status"], "success")
        task = client.get(f"/api/tasks/{self.started[0]}").json["task"]
        self.assertEqual(task["state"], "succeeded")
        self.assertTrue(task["finished"])
        self.assertEqual(task["result"]["fileList"], response.json["fileList"])
        self.assertEqual(len(list(Path(self.output).glob("job-*.pdf"))), 1)

    def test_cancel_waiting_translation_releases_slot_without_starting_engine(self):
        first = self.submit().json['taskId']
        queued = self.submit().json['taskId']
        response = self.client.post('/api/task/cancel', json={'taskId': queued})
        if response.status_code != 200:
            self.release.set()
            self.wait_for_cleanup(2)
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(self.client.get(f'/api/tasks/{queued}').json['task']['state'], 'cancelled')
        third = self.submit().json['taskId']
        self.release.set()
        self.wait_for_cleanup(3)
        self.assertEqual(self.started, [first, third])
        self.assertEqual(self.client.post('/api/task/cancel', json={'taskId': first}).status_code, 409)

    def test_next_cancel_stops_engine_and_its_child_before_reporting_cancelled(self):
        ready = Path(self.output) / 'ready'
        sentinel = Path(self.output) / 'still-running'
        code = ('import pathlib,sys,time; pathlib.Path(sys.argv[1]).touch(); '
                'time.sleep(1.8); pathlib.Path(sys.argv[2]).touch()')
        parent = ('import subprocess,sys; '
                  'subprocess.run([sys.executable,"-c",*sys.argv[1:]])')

        def worker(task_id, path, config, plan):
            execute.execute_with_progress([sys.executable, '-c', parent, code, str(ready), str(sentinel)],
                                          task_id, self.options, None)
            return self.run_offline_translation(task_id, path, config, plan)

        self.release.set()
        self.enterContext(patch.object(execute, 'task_manager', server.task_manager))
        self.translator._execute_translate_job = worker
        task_id = self.submit().json['taskId']
        deadline = time.monotonic() + 5
        while not ready.exists() and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(ready.exists())
        response = self.client.post('/api/task/cancel', json={'taskId': task_id})
        self.wait_for_cleanup(1)
        self.assertEqual(response.status_code, 200, response.json)
        self.assert_cancelled(task_id)
        self.assertFalse(list(Path(self.output).glob('job-*.pdf')))
        time.sleep(2)
        self.assertFalse(sentinel.exists())

    def test_next_cancel_during_preparation_does_not_publish_working_files(self):
        ready = Event()
        def worker(task_id, path, config, plan):
            ready.set()
            return self.run_offline_translation(task_id, path, config, plan)
        self.translator._execute_translate_job = worker
        task_id = self.submit().json['taskId']
        self.assertTrue(ready.wait(3))
        task = self.client.get(f'/api/tasks/{task_id}').json['task']
        statuses = [self.client.post('/api/task/cancel', json={'taskId': task_id}).status_code for _ in range(2)]
        self.release.set()
        self.wait_for_cleanup(1)
        self.assert_cancelled(task_id)
        self.assertTrue(task.get('canCancel'))
        self.assertEqual(statuses, [200, 200])
        self.assertFalse(list(Path(self.output).glob('job-*.pdf')))

    def test_migrates_old_submissions_and_keeps_restored_results_pollable(self):
        path = Path(self.output) / "previous.sqlite3"
        old_id = uuid4().hex
        record = {"taskId": old_id, "state": "succeeded", "finished": True, "fileList": ["old.pdf"]}
        with sqlite3.connect(path) as connection:
            connection.execute("""CREATE TABLE tasks (id TEXT PRIMARY KEY, request_digest TEXT,
                               finished INTEGER NOT NULL, updated_at TEXT NOT NULL, record TEXT NOT NULL)""")
            connection.execute("INSERT INTO tasks VALUES (?, ?, 1, ?, ?)",
                               (old_id, "digest", "2026-12-01", json.dumps(record)))
        connection.close()
        manager = TaskManager()
        manager.use_database(path)
        self.assertEqual(manager.claim_request(old_id, "digest", str(uuid4())), old_id)
        self.assertEqual(manager.get_task_record(old_id)["fileList"], ["old.pdf"])
        self.assertEqual(manager.get_history()[0]["taskId"], old_id)

    def test_single_task_route_restores_completed_artifact_after_restart(self):
        self.release.set()
        request_id = uuid4().hex
        task_id = self.submit(request_id=request_id).json["taskId"]
        self.wait_for_cleanup(1)

        with patch.object(server, "task_manager", TaskManager()):
            client = server.PDFTranslator(self.options).app.test_client()
            self.client = client
            self.assertEqual(self.submit(request_id=request_id).json["taskId"], task_id)
            response = client.get(f"/api/tasks/{task_id}")
            self.assertEqual(response.status_code, 200)
            result = response.json["task"]
            self.assertEqual(result["state"], "succeeded")
            self.assertEqual(len(result["fileList"]), 1)
            with client.get(f"/translatedFile/{result['fileList'][0]}") as file:
                self.assertEqual(file.data, PDF)

    def test_restarted_server_marks_unfinished_task_interrupted(self):
        task_id = uuid4().hex
        server.task_manager.add_task(task_id, {
            "fileName": "sample.pdf",
            "taskId": task_id,
            "active": True,
            "finished": False,
            "state": "running",
        })
        with patch.object(server, "task_manager", TaskManager()):
            client = server.PDFTranslator(self.options).app.test_client()
            response = client.get(f"/api/tasks/{task_id}")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["task"]["state"], "interrupted")
            self.assertTrue(response.json["task"]["finished"])

    def test_control_panel_updates_admission_and_starts_waiting_jobs(self):
        self.enterContext(patch.object(server, "config_folder", self.output))
        for invalid in (True, 0, 1.5, 9):
            self.assertEqual(self.client.post("/api/config/concurrency", json={"max_concurrent_jobs": invalid}).status_code, 400)
        first_started, second_started = Event(), Event()
        worker = self.translator._execute_translate_job
        def track(*args):
            (second_started if first_started.is_set() else first_started).set()
            return worker(*args)
        self.translator._execute_translate_job = track
        self.submit()
        self.assertTrue(first_started.wait(3))
        self.submit()
        self.assertEqual(self.client.post("/api/config/concurrency", json={"max_concurrent_jobs": 2}).status_code, 200)
        self.assertTrue(second_started.wait(3))
        self.assertEqual(self.client.post("/api/config/concurrency", json={"max_concurrent_jobs": 1}).status_code, 200)
        self.assertEqual(self.submit().status_code, 429)
        self.release.set()
        self.wait_for_cleanup(2)
        self.assertEqual(self.client.get("/api/config").json["config"]["max_concurrent_jobs"], 1)

    def test_crop_is_queued_and_diagnostics_are_scoped_to_the_task(self):
        def crop(config, source, kind, target, product):
            Path(target).write_bytes(PDF)
        with patch.object(self.translator.cropper, "crop_pdf", side_effect=crop):
            response = self.submit(route="/crop")
            self.assertEqual(response.json["status"], "accepted")
            self.wait_for_cleanup(1)
            task_id = response.json["taskId"]
            self.assertEqual(self.restart_record(task_id)["state"], "succeeded")
            log = self.client.get(f"/api/task/{task_id}/log").json
            self.assertEqual(log["taskId"], task_id)
            self.assertTrue(log["lines"])
            self.assertTrue(log["reportText"])
            self.assertEqual(self.submit(route="/crop", asynchronous=False).json["status"], "success")

    def test_pool_replay_requires_current_authorization_even_when_queue_is_full(self):
        config = Path(__file__).resolve().parents[1] / 'config' / 'account_pools.json.example'
        pools = server.AccountPools(json.loads(config.read_text(encoding='utf-8')), port=8891,
                                    key_resolver=lambda name: 'offline-' + name)
        self.translator.account_pools = pools
        params = dict(request_id=uuid4().hex, accountPool=dict(id='lab', libraryId=1, splitBatches=False))
        with patch.object(server, 'pool_runtime_available', return_value=True):
            try:
                self.client.environ_base['HTTP_AUTHORIZATION'] = 'Bearer ' + pools.client_token
                original = self.submit(**params)
                self.assertEqual(original.status_code, 200, original.json)
                self.assertEqual(self.submit().status_code, 200)
                self.client.environ_base.pop('HTTP_AUTHORIZATION')
                self.assertEqual(self.submit(**params).status_code, 403)
                self.client.environ_base['HTTP_AUTHORIZATION'] = 'Bearer ' + pools.client_token
                replay = self.submit(**params)
                self.assertEqual(replay.json['taskId'], original.json['taskId'])
                self.assertTrue(replay.json['canCancel'])
            finally:
                self.release.set()
            self.wait_for_cleanup(2)
            self.assertEqual(len(self.started), 2)

    def test_ordinary_next_keeps_layout_cache_without_inheriting_pool_slots(self):
        self.use_next_runtime(dict(outcome='complete', translated=1, unresolved=0, pages=[]))
        self.translator.account_pools = SimpleNamespace(layout_concurrency=2)
        with patch.dict('os.environ', {
            'ZOTERO_PDF2ZH_JOB_DIR': 'stale', 'ZOTERO_PDF2ZH_LAYOUT_LOCK': 'stale.lock',
            'ZOTERO_PDF2ZH_LAYOUT_SLOTS': '2', 'ZOTERO_PDF2ZH_LAYOUT_CACHE': 'stale-cache',
        }):
            response = self.submit(asynchronous=False, layoutLibraryId=7)
        self.assertEqual(response.status_code, 200, response.json)
        cmd, env = self.launches[0]
        self.assertNotIn('--pool-task-id', cmd)
        self.assertNotIn('ZOTERO_PDF2ZH_JOB_DIR', env)
        self.assertNotIn('ZOTERO_PDF2ZH_LAYOUT_SLOTS', env)
        self.assertNotIn('ZOTERO_PDF2ZH_LAYOUT_LOCK', env)
        self.assertEqual(Path(env['ZOTERO_PDF2ZH_LAYOUT_STATE']), Path(self.output).resolve() / '.task-state')
        self.assertRegex(env['ZOTERO_PDF2ZH_LAYOUT_CACHE'], r'^7-[a-f0-9]{64}$')

    def test_queue_rejects_excess_jobs_before_staging_them(self):
        try:
            request_id = uuid4().hex
            first = self.submit(request_id=request_id)
            queued = self.submit()
            with patch.object(self.translator, "process_request", wraps=self.translator.process_request) as stage:
                for route in ("/translate", "/compare", "/crop-compare"):
                    with self.subTest(route=route):
                        self.assertEqual(self.submit(route=route).status_code, 429)
                retry_id = uuid4().hex
                full = self.submit(request_id=retry_id)
                self.assertEqual(full.status_code, 429)
                self.assertGreater(int(full.headers["Retry-After"]), 0)
                replay = self.submit(request_id=request_id)
                self.assertEqual(replay.json["taskId"], first.json["taskId"])
            self.assertEqual(first.status_code, 200)
            self.assertEqual(queued.status_code, 200)
            stage.assert_not_called()
            task = self.client.get(f"/api/tasks/{queued.json['taskId']}").json["task"]
            self.assertEqual(task["state"], "queued")
        finally:
            self.release.set()
            self.wait_for_cleanup(2)
        self.assertEqual(self.started, [first.json["taskId"], queued.json["taskId"]])
        retried = self.submit(request_id=retry_id)
        self.assertEqual(retried.status_code, 200)
        self.wait_for_cleanup(3)

    def test_invalid_requests_release_their_slots(self):
        self.release.set()
        for route in ("/translate", "/compare", "/crop-compare"):
            with self.subTest(route=route):
                self.assertEqual(self.submit(route=route, filename="invalid.txt").status_code, 400)
        self.assertEqual(self.submit().status_code, 200)
        self.wait_for_cleanup(1)

    def test_upload_limit_rejects_before_opening_a_work_directory(self):
        self.release.set()
        response = self.submit(pdf=b"x" * 1024 * 1024)
        self.assertEqual(response.status_code, 413)
        self.assertEqual(list(Path(self.output).glob(".job-*")), [])
        self.assertEqual(self.started, [])

    def test_truncated_upload_does_not_claim_the_client_submission_id(self):
        key = uuid4().hex
        response = self.client.open(
            "/translate", method="POST", content_type="application/json",
            headers={"X-PDF2zh-Protocol": "accepted", "X-PDF2zh-Request-Id": key},
            environ_overrides={"wsgi.input": io.BytesIO(b"{"), "CONTENT_LENGTH": "123"},
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(server.task_manager.has_submission(key))
        self.assertEqual(list(Path(self.output).glob(".job-*")), [])
        self.release.set()
        self.assertEqual(self.submit(request_id=key).status_code, 200)
        self.wait_for_cleanup(1)
