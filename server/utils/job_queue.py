import threading
from collections import deque
from concurrent.futures import Future
from contextlib import contextmanager


class JobQueue:
    """Bound total accepted work and reuse daemon workers while work is waiting."""

    def __init__(self, max_concurrent, max_pending):
        self._max_concurrent = max_concurrent
        self._slots = threading.BoundedSemaphore(max_concurrent + max_pending)
        self._lock = threading.Lock()
        self._pending = deque()
        self._worker_count = 0

    @contextmanager
    def reserve(self):
        """Hold a slot while staging. Scheduling transfers that slot to the worker."""
        if not self._slots.acquire(blocking=False):
            yield None
            return
        scheduled = False

        def schedule(work):
            nonlocal scheduled
            if scheduled:
                raise RuntimeError("A queue slot can schedule only one job.")
            future = self._enqueue(work)
            scheduled = True
            return future

        try:
            yield schedule
        finally:
            if not scheduled:
                self._slots.release()

    def _enqueue(self, work):
        with self._lock:
            future = Future()
            self._pending.append((work, future))
            if self._worker_count < self._max_concurrent:
                try:
                    threading.Thread(target=self._run, daemon=True).start()
                except RuntimeError:
                    self._pending.pop()
                    raise
                self._worker_count += 1
            return future

    def _run(self):
        while True:
            with self._lock:
                if not self._pending:
                    self._worker_count -= 1
                    return
                work, future = self._pending.popleft()
            error = None
            result = None
            try:
                result = work()
            except BaseException as exc:
                error = exc
            finally:
                self._slots.release()
            if error is None:
                future.set_result(result)
            else:
                future.set_exception(error)
