"""One disposable local Next runner. No credentials or document until handoff."""

import json
import subprocess
import sys
import threading
from contextlib import suppress
from pathlib import Path

from utils.environment_lifecycle import NEXT_POLICY_RUNNER


def enough_memory():
    if sys.platform != 'win32':
        return False
    import ctypes

    # MEMORYSTATUSEX contains two DWORDs followed by seven DWORDLONGs.
    memory = (ctypes.c_ulonglong * 8)()
    memory[0] = ctypes.sizeof(memory)
    return bool(ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(memory)) and memory[2] >= 3 * 1024**3)


def _retire(process):
    with suppress(OSError):
        process.stdin.close()
    try:
        process.wait(timeout=4)
    except (OSError, subprocess.TimeoutExpired):
        if process.poll() is None:
            with suppress(OSError, subprocess.TimeoutExpired):
                subprocess.run(['taskkill.exe', '/PID', str(process.pid), '/T', '/F'],
                               creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True, timeout=10, check=False)
            with suppress(OSError, subprocess.TimeoutExpired):
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=2)
    finally:
        with suppress(OSError):
            process.stdout.close()


class EngineStandby:
    def __init__(self):
        self.lock = threading.Lock()
        self.process = None
        self.ready = False
        self.closed = False
        self.python = None
        self.env = None

    def start(self, python, env):
        if not Path(python).is_file() or not enough_memory():
            return
        with self.lock:
            self.python = str(python)
            self.env = dict(env)
        self.refill()

    def refill(self):
        with self.lock:
            if self.closed or self.process is not None or not self.python or not enough_memory():
                return
            try:
                child = subprocess.Popen(
                    [self.python, '-u', str(NEXT_POLICY_RUNNER), '--standby'], env=self.env,
                    # Drain startup warnings on the same pipe as the ready marker.
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    bufsize=0, creationflags=subprocess.CREATE_NO_WINDOW,
                )
            except OSError:
                return
            self.process = child
            threading.Thread(target=self._watch, args=(child,), name='next-standby', daemon=True).start()

    def _watch(self, child):
        expired = threading.Timer(90, self._discard, args=(child,), kwargs={'starting': True})
        expired.daemon = True
        expired.start()
        try:
            for line in child.stdout:
                if line.strip() == b'NEXT_STANDBY_READY':
                    with self.lock:
                        if self.process is child and not self.closed:
                            self.ready = True
                    return
        except (ValueError, OSError):
            pass
        finally:
            expired.cancel()
        self._discard(child)

    def _discard(self, child, *, starting=False):
        with self.lock:
            if self.process is not child or (starting and self.ready):
                return
            self.process = None
            self.ready = False
        _retire(child)

    def take(self, command, env):
        if command[1:3] != ['-u', str(NEXT_POLICY_RUNNER)] or '--config-file' not in command:
            return None
        with self.lock:
            if not self.ready or self.closed or Path(command[0]) != Path(self.python):
                return None
            if any(self.env.get(k) != env.get(k) for k in ('HOME', 'USERPROFILE', 'PYTHONPATH', 'PATH')):
                return None
            child, self.process, self.ready = self.process, None, False
        if child.poll() is not None or not enough_memory():
            _retire(child)
            return None
        # A newline commits one request to this process. Never replay after a
        # write failure because the child may already have received the task.
        try:
            payload = json.dumps([command[3:], env]).encode('ascii') + b'\n'
            view = memoryview(payload)
            while view:
                written = child.stdin.write(view)
                if not written:
                    raise BrokenPipeError('Next runner closed before handoff')
                view = view[written:]
            child.stdin.close()
            return child
        except BaseException:
            _retire(child)
            raise

    def close(self):
        with self.lock:
            self.closed = True
            child = self.process
        if child is not None:
            self._discard(child)
