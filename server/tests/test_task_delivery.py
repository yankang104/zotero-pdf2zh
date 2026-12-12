import base64
import io
import json
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Condition, Event
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import UUID, uuid4

import server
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
            wenyi_data_dir=Path(self.output) / "wenyi",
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

    def run_offline_translation(self, task_id, input_path, config, engine):
        self.started.append(task_id)
        if not self.release.wait(5):
            raise RuntimeError("test did not release the offline worker")
        root = self.output if engine == "wenyi" else config.output_dir
        result = Path(root) / "sample.zh.mono.pdf"
        result.write_bytes(getattr(self, "result_bytes", PDF))
        return self.translator._complete_job_files(task_id, [result], "done", config)

    def submit(self, *, request_id=None, filename="sample.pdf", pdf=PDF,
               engine="pdf2zh_next", route="/translate", asynchronous=True):
        headers = {"X-PDF2zh-Protocol": "accepted"} if asynchronous else {}
        if request_id is not None:
            headers["X-PDF2zh-Request-Id"] = request_id
        return self.client.post(
            route,
            headers=headers,
            json={
                "engine": engine,
                "next_service": "bing",
                **({"llm_api": {"service": "deepseek", "apiKey": "offline-test-key"}}
                   if engine == "wenyi" else {}),
                "fileName": filename,
                "fileContent": base64.b64encode(pdf).decode("ascii"),
                "mono": True,
                "dual": False,
            },
        )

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
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.started, [first.json["taskId"]])

    def test_wenyi_uses_server_uuid_with_an_opaque_client_submission_id(self):
        request_id = "Zotero_client_job_" + "z" * 16
        self.release.set()
        response = self.submit(request_id=request_id, engine="wenyi")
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

    def test_sync_client_and_poll_agree_on_cancel_during_publication(self):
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
            response = self.submit(engine="wenyi", asynchronous=False)
        self.assertEqual(observed, [200, 200, ("cancelling", False)])
        self.assertEqual(response.json["status"], "cancelled")
        task = client.get(f"/api/tasks/{self.started[0]}").json["task"]
        self.assertEqual(task["state"], "cancelled")
        self.assertTrue(task["finished"])
        self.assertTrue((Path(self.output) / "sample.zh.mono.pdf").exists())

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
                self.assertEqual(self.submit(request_id=retry_id).status_code, 429)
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
