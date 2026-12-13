import threading
from collections import deque
from concurrent.futures import Future
from contextlib import contextmanager


class JobQueue:
    """Bound total accepted work and reuse daemon workers while work is waiting."""

    def __init__(self, max_concurrent, max_pending):
        self._max_concurrent = max_concurrent
        self._max_pending = max_pending
        self._admitted = 0
        self._lock = threading.Lock()
        self._pending = deque()
        self._worker_count = 0

    @contextmanager
    def reserve(self):
        """Hold a slot while staging. Scheduling transfers that slot to the worker."""
        with self._lock:
            available = self._admitted < self._max_concurrent + self._max_pending
            if available:
                self._admitted += 1
        if not available:
            yield None
            return
        scheduled = False

        def schedule(work, task_id=None):
            nonlocal scheduled
            if scheduled:
                raise RuntimeError("A queue slot can schedule only one job.")
            future = self._enqueue(work, task_id)
            scheduled = True
            return future

        try:
            yield schedule
        finally:
            if not scheduled:
                self._release()

    def _release(self):
        with self._lock:
            self._admitted -= 1

    @property
    def max_concurrent(self):
        with self._lock:
            return self._max_concurrent

    def configure_concurrency(self, limit):
        # Running work is never interrupted when the operator lowers the limit.
        with self._lock:
            self._max_concurrent = limit
            for _ in range(min(len(self._pending), limit - self._worker_count)):
                self._start_worker()

    def _start_worker(self):
        threading.Thread(target=self._run, daemon=True).start()
        self._worker_count += 1

    def _enqueue(self, work, task_id):
        with self._lock:
            future = Future()
            self._pending.append((work, future, task_id))
            if self._worker_count < self._max_concurrent:
                try:
                    self._start_worker()
                except RuntimeError:
                    self._pending.pop()
                    raise
            return future

    def finish_pending(self, task_id):
        # The manager has already marked this job cancelling. Run only its
        # normal cleanup path, even when all engine slots are busy.
        with self._lock:
            entry = next((item for item in self._pending if item[2] == task_id), None)
            if entry is None:
                return
            self._pending.remove(entry)
        self._finish(*entry[:2])

    def _run(self):
        while True:
            with self._lock:
                if not self._pending or self._worker_count > self._max_concurrent:
                    self._worker_count -= 1
                    return
                work, future, _ = self._pending.popleft()
            self._finish(work, future)

    def _finish(self, work, future):
        try:
            result = work()
        except BaseException as exc:
            future.set_exception(exc)
        else:
            future.set_result(result)
        finally:
            self._release()
