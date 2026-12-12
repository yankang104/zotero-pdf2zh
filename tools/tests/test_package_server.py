import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('package_server', Path(__file__).resolve().parents[1] / 'package_server.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class PackageTests(unittest.TestCase):
    def test_private_files_are_excluded_even_if_tracked_and_local_data_is_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            private = ['server/.env', 'server/.env.production', 'server/config/config.json',
                       'server/config/config.toml', 'server/translated/private.pdf',
                       'server/utils/__pycache__/cache.pyc', 'server/wenyi-tasks/key.json',
                       'server/custom-config.yaml', 'server/tests/private.pdf',
                       'server/zotero-pdf2zh-next-venv/lib/private.py']
            public = sorted(package.REQUIRED | {'server/utils/helper.py'})
            for name in private + public:
                p = root / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text('fixture-content')
            (root / 'server/Start-Server.cmd').write_bytes(b'@echo off\nexit /b 0\n')
            subprocess.run(['git', '-C', str(root), 'add', '.'], check=True)
            untracked = root / 'server/utils/local.py'
            untracked.write_text('private-untracked')
            output = root / 'dist/server.zip'
            package.build(root, output)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(set(archive.namelist()), set(public))
                self.assertEqual(archive.read('server/Start-Server.cmd'), b'@echo off\r\nexit /b 0\r\n')
                for name in ('Start-Server.command', 'Start-Server.desktop'):
                    info = archive.getinfo('server/' + name)
                    self.assertEqual(info.create_system, 3)
                    self.assertEqual(info.external_attr >> 16, 0o100755)
            for name in private:
                self.assertEqual((root / name).read_text(), 'fixture-content')
            self.assertTrue(untracked.exists())

    def test_missing_required_file_fails_without_overwriting_existing_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            output = root / 'server.zip'
            output.write_bytes(b'old-archive')
            with self.assertRaises(ValueError):
                package.build(root, output)
            self.assertEqual(output.read_bytes(), b'old-archive')

    def test_runtime_import_must_be_packaged_before_replacing_previous_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            for name in package.REQUIRED:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('fixture')
            (root / 'server/server.py').write_text(
                'def translate():\n    from utils.runtime import translate_pdf\n'
            )
            subprocess.run(['git', 'add', 'server'], cwd=root, check=True)
            runtime = root / 'server/utils/runtime.py'
            runtime.parent.mkdir()
            runtime.write_text('def translate_pdf():\n    pass\n')
            output = root / 'server.zip'
            output.write_bytes(b'old-archive')
            with self.assertRaisesRegex(ValueError, r'utils\.runtime'):
                package.build(root, output)
            self.assertEqual(output.read_bytes(), b'old-archive')
            subprocess.run(['git', 'add', 'server/utils/runtime.py'], cwd=root, check=True)
            package.build(root, output)
            with zipfile.ZipFile(output) as archive:
                self.assertIn('server/utils/runtime.py', archive.namelist())

    def test_tracked_utility_removed_in_worktree_is_not_packaged(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            for name in package.REQUIRED | {'server/utils/retired.py'}:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('fixture')
            subprocess.run(['git', 'add', 'server'], cwd=root, check=True)
            (root / 'server/utils/retired.py').unlink()
            output = root / 'server.zip'
            package.build(root, output)
            with zipfile.ZipFile(output) as archive:
                self.assertNotIn('server/utils/retired.py', archive.namelist())

    def test_hidden_nested_files_are_never_allowed(self):
        for name in ['server/utils/.secret.py', 'server/utils/.cache/helper.py',
                     'server/utils/__pycache__/helper.py', 'server/config/.env.example']:
            self.assertFalse(package.allowed(name), name)
