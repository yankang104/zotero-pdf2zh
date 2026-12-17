"""SQLite index for recoverable job results and idempotent submissions."""

import json
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path

from utils.error_catalog import error_info


class TaskStoreError(RuntimeError):
    pass


class TaskStore:
    # Only persist fields needed to identify the job and retrieve its files.
    # In particular, engine output and request configuration can contain secrets.
    _FIELDS = (
        "taskId", "fileName", "engine", "service", "modelName",
        "startTime", "endTime", "active", "finished", "state", "status",
        "progress", "fileList", "filePaths", "outputDir", "quality", "errorCode", "failover", "rateLimit", "poolUsage",
    )

    def __init__(self, path):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY, finished INTEGER NOT NULL,
                    updated_at TEXT NOT NULL, record TEXT NOT NULL
                )
            """)
            connection.execute("""
                CREATE INDEX IF NOT EXISTS tasks_by_completion
                ON tasks(finished, updated_at DESC)
            """)
            if not connection.execute("PRAGMA table_info(submissions)").fetchone():
                connection.execute("""
                    CREATE TABLE submissions (
                        request_id TEXT PRIMARY KEY, request_digest TEXT NOT NULL,
                        task_id TEXT NOT NULL REFERENCES tasks(id)
                    )
                """)
                columns = connection.execute("PRAGMA table_info(tasks)")
                if any(column[1] == "request_digest" for column in columns):
                    # Earlier databases used the client submission ID as the task ID.
                    connection.execute("""
                        INSERT INTO submissions SELECT id, request_digest, id
                        FROM tasks WHERE request_digest IS NOT NULL
                    """)
            now = datetime.now().astimezone().isoformat()
            for (raw,) in connection.execute("SELECT record FROM tasks WHERE finished = 0").fetchall():
                task = json.loads(raw)
                task.update(active=False, finished=True, state="interrupted", status="failed", endTime=now)
                self._write(connection, task)

    @contextmanager
    def _connect(self):
        try:
            with closing(sqlite3.connect(self.path)) as connection, connection:
                connection.execute("PRAGMA foreign_keys = ON")
                yield connection
        except sqlite3.Error as exc:
            raise TaskStoreError(str(exc)) from exc

    def _write(self, connection, task):
        record = {key: task[key] for key in self._FIELDS if key in task}
        connection.execute("""
            INSERT INTO tasks (id, finished, updated_at, record) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                finished = excluded.finished, updated_at = excluded.updated_at, record = excluded.record
        """, (
            record["taskId"], bool(record.get("finished")),
            record.get("endTime") or record.get("startTime") or datetime.now().astimezone().isoformat(),
            json.dumps(record, ensure_ascii=False),
        ))

    def save(self, task):
        with self._connect() as connection:
            self._write(connection, task)

    def get_submission(self, request_id):
        with self._connect() as connection:
            return self._find_submission(connection, request_id)

    @staticmethod
    def _find_submission(connection, request_id):
        return connection.execute("""
            SELECT task_id, request_digest FROM submissions WHERE request_id = ?
        """, (request_id,)).fetchone()

    def claim(self, request_id, digest, task):
        """Create the submission and its pollable job in the same transaction."""
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = self._find_submission(connection, request_id)
            if existing is not None:
                return existing
            self._write(connection, task)
            connection.execute(
                "INSERT INTO submissions (request_id, request_digest, task_id) VALUES (?, ?, ?)",
                (request_id, digest, task["taskId"]),
            )
            return task["taskId"], digest

    @staticmethod
    def _restore(raw):
        task = json.loads(raw)
        if task.get("state") == "interrupted":
            task["error"] = "Server 在任务完成前重启了。请检查输出目录后再提交翻译。"
        elif task.get("state") == "failed":
            if "errorCode" in task:
                info = error_info(task["errorCode"], rate_limit=task.get("rateLimit"))
                task["result"] = {"status": "error", **info}
                if task['errorCode'] == 'LLM_FAILOVER_EXHAUSTED' and task.get('failover'):
                    from utils.failover import exhaustion_message
                    task['result'].update(userMessage=exhaustion_message(task['failover']), failover=task['failover'])
                task["error"] = task["result"]["userMessage"]
            else:
                task["error"] = "翻译任务失败。请查看当时的 Server 日志。"
        return task

    def get(self, task_id):
        with self._connect() as connection:
            row = connection.execute("SELECT record FROM tasks WHERE id = ?", (task_id,)).fetchone()
            return self._restore(row[0]) if row else None

    def history(self, limit):
        with self._connect() as connection:
            rows = connection.execute("""
                SELECT record FROM tasks WHERE finished = 1 ORDER BY updated_at DESC LIMIT ?
            """, (limit,))
            return [self._restore(raw) for (raw,) in rows]
