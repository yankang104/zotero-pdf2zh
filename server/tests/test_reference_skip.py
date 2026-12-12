"""Next enables reference layout independently of saved skip preferences."""

import contextlib
import io
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

from utils import table_runtime
from utils.config import Config
from utils.reference_layout import reference_layout_supported


class ReferenceRuntimeTests(unittest.TestCase):
    def test_next_uses_layout_runner_without_a_request_flag(self):
        command = [sys.executable, '-m', 'pdf2zh_next', 'file.pdf']
        wrapped = table_runtime.prepare_table_runtime_command(command)
        self.assertEqual(wrapped[:2], [sys.executable, '-u'])
        self.assertEqual(Path(wrapped[2]).name, 'table_runner.py')
        self.assertEqual(wrapped[3:], ['none', 'file.pdf'])

    def test_system_mode_can_use_next_installed_in_the_server_interpreter(self):
        with patch.object(table_runtime.shutil, 'which', return_value=None):
            wrapped = table_runtime.prepare_table_runtime_command(['pdf2zh_next', 'file.pdf'])
        self.assertEqual(wrapped[0], sys.executable)
        self.assertEqual(wrapped[3:], ['none', 'file.pdf'])

    def test_legacy_engine_command_is_not_wrapped(self):
        command = [sys.executable, '-m', 'pdf2zh', 'file.pdf']
        self.assertIs(table_runtime.prepare_table_runtime_command(command), command)

    def test_legacy_request_field_does_not_skip_references(self):
        with contextlib.redirect_stdout(io.StringIO()):
            request = Config({'engine': 'pdf2zh_next', 'skipReferences': 'true'})
        self.assertFalse(hasattr(request, 'skip_references'))

    def test_reference_labels_require_native_support(self):
        package = ModuleType('babeldoc')
        with patch.dict(sys.modules, {'babeldoc': package}):
            package._rust_il = SimpleNamespace()
            self.assertFalse(reference_layout_supported())
            package._rust_il.REFERENCE_ENTRY_LAYOUT = True
            self.assertTrue(reference_layout_supported())


if __name__ == '__main__':
    unittest.main()
