import threading
from contextvars import ContextVar
from contextlib import contextmanager
from copy import deepcopy
import time
from datetime import datetime
from pathlib import Path

from utils.task_store import TaskStore, TaskStoreError


class TaskRequestConflict(ValueError):
    """A submission ID was already used with different request data."""


class TaskManager:
    _HISTORY_LIMIT = 200

    def __init__(self):
        self._current = ContextVar('current_pdf_job', default=None)
        self._stoppers = {}
        self._submissions = {}
        self._expires_at = {}
        self._store = None
        self.active_tasks = {}
        self.progress_history = []
        self.lock = threading.RLock()

    @contextmanager
    def bind_current_task(self, task_id):
        token = self._current.set(task_id)
        try:
            yield
        finally:
            self._current.reset(token)

    def current_task_id(self):
        return self._current.get()

    def report_stage(self, message, task_id=None, progress=None):
        task_id = task_id or self.current_task_id()
        if task_id:
            updates = {"message": message}
            if progress is not None:
                updates["progress"] = progress
            self.update_task(task_id, updates)

    def use_database(self, path):
        with self.lock:
            if self._store is None:
                self._store = TaskStore(path)
            elif self._store.path != Path(path).resolve():
                raise RuntimeError("The task database is already configured.")

    @staticmethod
    def _now():
        return datetime.now().astimezone().isoformat()

    def _expire_active(self):
        now = time.monotonic()
        expired = [task_id for task_id, deadline in self._expires_at.items()
                   if deadline <= now]
        for task_id in expired:
            self._expires_at.pop(task_id)
            self.active_tasks.pop(task_id, None)

    def has_submission(self, request_id):
        with self.lock:
            if self._store:
                return self._store.get_submission(request_id) is not None
            return request_id in self._submissions

    def claim_request(self, request_id, digest, task_id):
        """Return the original task ID on replay, even after a Server restart."""
        with self.lock:
            task = {
                "taskId": task_id, "startTime": self._now(),
                "active": True, "finished": False, "state": "queued",
                "status": "queued", "message": "正在准备翻译任务…", "progress": 0,
            }
            if self._store:
                original_id, original_digest = self._store.claim(request_id, digest, task)
            else:
                original_id, original_digest = self._submissions.setdefault(request_id, (task_id, digest))
            if original_digest != digest:
                raise TaskRequestConflict("此请求编号已用于不同的翻译内容。请重新提交。")
            if original_id == task_id:
                self.active_tasks[task_id] = task
            return original_id

    def add_task(self, task_id, info, stopper=None):
        with self.lock:
            self._expire_active()
            task = dict(info, taskId=task_id)
            task.setdefault("state", "queued")
            if self._store:
                self._store.save(task)
            self.active_tasks[task_id] = task
            if callable(stopper):
                self._stoppers[task_id] = stopper

    def start_task(self, task_id):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if not task or task.get("state") != "queued":
                return False
            task.update(state="running", status="running", message="正在初始化…")
            return True

    def update_task(self, task_id, updates):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if task is not None and task.get("state") == "running":
                task.update(updates)

    def record_pool_usage(self, task_id, usage):
        # Preserve sent requests during cancellation without reopening a task for progress updates.
        with self.lock:
            task = self.active_tasks.get(task_id)
            if task and task.get('state') in ('running', 'cancelling'):
                task['poolUsage'] = deepcopy(usage)

    def get_task(self, task_id):
        with self.lock:
            self._expire_active()
            task = self.active_tasks.get(task_id)
            return deepcopy(task) if task else None

    def get_task_record(self, task_id):
        with self.lock:
            task = self.get_task(task_id)
            if task is not None:
                return task
            for record in self.progress_history:
                if record["taskId"] == task_id:
                    return deepcopy(record)
            return self._store.get(task_id) if self._store else None

    def register_stopper(self, task_id, stopper):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if not task or task.get('finished'):
                return
            if task.get('state') != 'cancelling':
                previous = self._stoppers.get(task_id)
                if previous is None:
                    self._stoppers[task_id] = stopper
                else:
                    def stop_all():
                        try:
                            previous()
                        finally:
                            stopper()
                    self._stoppers[task_id] = stop_all
                return
        # Cancellation raced with process creation.
        stopper()

    def begin_publication(self, task_id):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if task and task.get('state') == 'cancelling':
                return False
            if task:
                task['canCancel'] = False
            return True

    def cancel_task(self, task_id):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if not task:
                return None
            if task.get("state") in {"cancelling", "cancelled"}:
                return task["state"]
            if task.get("finished") or not task.get('canCancel', True):
                return None
            stopper = self._stoppers.get(task_id)
            task.update(state="cancelling", status="cancelling", canCancel=False, message="已请求取消，正在等待任务收尾…")
        if callable(stopper):
            try:
                stopper()
            except Exception as exc:
                print(f"⚠️ 停止任务 {task_id} 的运行时失败: {exc}")
        return "cancelling"

    def finish_cancellation(self, task_id):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if task and task.get("state") == "cancelling":
                return self.complete_task(task_id, "cancelled", message="用户已取消此任务。")
            return False

    def complete_task(
        self, task_id, status, message=None, file_list=None, error=None,
        file_paths=None, output_dir=None, result=None,
    ):
        with self.lock:
            task = self.active_tasks.get(task_id)
            if not task or task.get("finished"):
                return False
            if task.get("state") == "cancelling" and status != "cancelled":
                return False
            terminal = dict(
                task, active=False, finished=True, canCancel=False, endTime=self._now(),
                state={"success": "succeeded", "cancelled": "cancelled"}.get(status, "failed"),
                status={"success": "完成", "cancelled": "已取消"}.get(status, "失败"),
            )
            if status == "success":
                terminal["progress"] = 100
            for key, value in (
                ("message", message), ("fileList", file_list), ("filePaths", file_paths),
                ("outputDir", output_dir), ("result", result), ("error", error),
            ):
                if value:
                    terminal[key] = value
            if result:
                for key in ("errorCode", "quality", "rateLimit"):
                    if key in result:
                        terminal[key] = result[key]
            history = dict(terminal, status=status)
            if self._store:
                try:
                    self._store.save(history)
                except TaskStoreError as exc:
                    if status == "success":
                        raise TaskStoreError("PDF 已生成，但任务结果保存失败。请在输出目录查看文件。") from exc
                    print(f"⚠️ 无法持久化任务 {task_id} 的结果: {exc}")
            self._stoppers.pop(task_id, None)
            self.active_tasks[task_id] = terminal
            self._expires_at[task_id] = time.monotonic() + 30
            self.progress_history.insert(0, history)
            del self.progress_history[self._HISTORY_LIMIT:]
            return True

    def get_active_tasks_list(self):
        with self.lock:
            self._expire_active()
            return deepcopy(list(self.active_tasks.values()))

    def get_history(self):
        with self.lock:
            if self._store is None:
                return deepcopy(self.progress_history)
            records = {task["taskId"]: task for task in self._store.history(self._HISTORY_LIMIT)}
            records.update((task["taskId"], deepcopy(task)) for task in self.progress_history)
            return sorted(
                records.values(), key=lambda task: task.get("endTime") or task.get("startTime") or "",
                reverse=True,
            )[:self._HISTORY_LIMIT]


task_manager = TaskManager()
