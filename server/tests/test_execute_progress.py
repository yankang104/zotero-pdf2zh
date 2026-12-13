"""Exercise the Windows adapter with real, concurrent child output."""

import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from importlib.util import find_spec
from io import StringIO
from types import SimpleNamespace
from unittest.mock import Mock, patch

from utils import execute


class TerminalOutputTest(unittest.TestCase):
    def test_task_logs_receive_complete_redacted_lines_across_pty_reads(self):
        task = "split-terminal-output"
        self.addCleanup(execute.clear_engine_tail, task)
        chunks = [b"Error: api_key=", b"fake-private-value\r\n", "诊断".encode()[:2],
                  "诊断".encode()[2:] + b" final line"]
        terminal = StringIO()
        with redirect_stdout(terminal):
            execute._consume_pty_output(chunks, task)
        self.assertEqual(terminal.getvalue(), b"".join(chunks).decode())
        log = execute.get_task_log_lines(task)
        self.assertEqual(len(log), 2)
        self.assertNotIn("fake-private-value", "".join(log))
        self.assertIn("诊断 final line", log[-1])
        self.assertNotIn("fake-private-value", execute.engine_tail_for_error(task_id=task))

    def test_terminal_disconnect_and_real_input_error_are_distinct(self):
        import errno
        for error in (errno.EIO, errno.EBADF):
            with self.subTest(error=error), patch.object(
                execute.select, "select", return_value=([42], [], [])
            ), patch.object(execute.os, "read", side_effect=OSError(error, "read failed")):
                if error == errno.EIO:
                    self.assertEqual(list(execute._pty_chunks(42, Mock())), [])
                else:
                    with self.assertRaises(OSError):
                        list(execute._pty_chunks(42, Mock()))


class WindowsProgressTest(unittest.TestCase):
    def test_concurrent_child_streams_keep_progress_and_errors_in_their_task(self):
        code = r'''
import os
import sys
import time

task, first_pct, final_pct, code = sys.argv[1:]
progress_pipe = 1 if task == "first-task" else 2
os.write(progress_pipe, f"\x1b[2K\rtranslate ━ {first_pct}/".encode("utf-8"))
time.sleep(0.04)
os.write(progress_pipe, b"100\r")
os.write(progress_pipe, f"translate ━ {final_pct}/100\r\n".encode("utf-8"))
error = f"{task} Error while Running 1/2 诊断".encode("utf-8")
os.write(1, error[:-1])
time.sleep(0.04)
os.write(1, error[-1:])
os.write(2, f"{task} diagnostic on stderr\n".encode("utf-8"))
sys.exit(int(code))
'''
        task_manager = Mock()
        options = SimpleNamespace(enable_venv=False)
        stdout, stderr = StringIO(), StringIO()

        def translate(task, first_pct, final_pct, exit_code):
            command = [sys.executable, '-u', '-c', code, task, first_pct, final_pct, exit_code]
            try:
                execute.execute_with_progress(command, task, options, None)
            except subprocess.CalledProcessError as exc:
                return exc
            return None

        with (
            patch.object(execute, 'task_manager', task_manager),
            patch.object(execute.sys, 'platform', 'win32'),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
            ThreadPoolExecutor(max_workers=2) as workers,
        ):
            first = workers.submit(translate, 'first-task', '11', '100', '7')
            second = workers.submit(translate, 'second-task', '23', '48', '0')
            first_error = first.result(timeout=15)
            self.assertIsNone(second.result(timeout=15))

        def progress_for(task_id):
            return sorted(
                data['progress']
                for (task, data), _ in task_manager.update_task.call_args_list
                if task == task_id and 'progress' in data
            )

        self.addCleanup(execute.clear_engine_tail, 'first-task')
        self.addCleanup(execute.clear_engine_tail, 'second-task')
        self.assertEqual(progress_for('first-task'), [11, 99])
        self.assertEqual(progress_for('second-task'), [23, 48])
        self.assertIsInstance(first_error, subprocess.CalledProcessError)
        self.assertEqual(first_error.returncode, 7)
        self.assertIn('first-task Error while Running 1/2 诊断', first_error.stderr)
        self.assertNotIn('second-task', first_error.stderr)
        self.assertIn('second-task Error while Running 1/2 诊断', stdout.getvalue())
        self.assertIn('second-task diagnostic on stderr', stderr.getvalue())

    @unittest.skipUnless(find_spec('rich'), 'Rich is installed with pdf2zh_next')
    def test_rich_overall_progress_stays_readable_in_a_narrow_parent_terminal(self):
        code = '''
from rich.progress import (
    BarColumn, MofNCompleteColumn, Progress, TextColumn,
    TimeElapsedColumn, TimeRemainingColumn,
)

with Progress(TextColumn("{task.description}"), BarColumn(), MofNCompleteColumn(),
              TimeElapsedColumn(), TimeRemainingColumn()) as display:
    overall = display.add_task("translate", total=100)
    display.add_task("Parse PDF and Create Intermediate Representation (1/1)", total=10)
    display.update(overall, completed=42, refresh=True)
'''
        manager = Mock()
        task_id = 'rich-progress-task'
        self.addCleanup(execute.clear_engine_tail, task_id)
        with (
            patch.object(execute, 'task_manager', manager),
            patch.object(execute.sys, 'platform', 'win32'),
            patch.object(execute, '_detect_terminal_size', return_value=(80, 24)),
            redirect_stdout(StringIO()),
            redirect_stderr(StringIO()),
        ):
            execute.execute_with_progress(
                [sys.executable, '-u', '-c', code], task_id,
                SimpleNamespace(enable_venv=False), None,
            )
        self.assertIn(
            {'progress': 42, 'status': 'running', 'message': 'translate 42/100'},
            [update for (task, update), _ in manager.update_task.call_args_list if task == task_id],
        )


if __name__ == '__main__':
    unittest.main()
