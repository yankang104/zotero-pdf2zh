import importlib.util
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('package_server', Path(__file__).resolve().parents[1] / 'package_server.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class PackageTests(unittest.TestCase):
    def test_windows_bundle_pins_next_and_babeldoc_and_excludes_unlisted_files(self):
        root = Path(__file__).resolve().parents[2]
        original = (root / "server/config/venv.json.example").read_bytes()
        with tempfile.TemporaryDirectory() as directory:
            wheel_dir = Path(directory) / "wheels"
            wheel_dir.mkdir()
            config = json.loads(original)
            for name in ("pdf2zh_next-2.10.2+yk.17-py3-none-any.whl",
                         "babeldoc-0.8.2+yk.15-cp311-abi3-win_amd64.whl"):
                data = name.encode("ascii")
                (wheel_dir / name).write_bytes(data)
                config["pdf2zh_next"]["sha256"][name] = hashlib.sha256(data).hexdigest()
            original = json.dumps(config).encode()
            (wheel_dir / "private.whl").write_bytes(b"private")
            contents = {"server/config/venv.json.example": original}
            package.add_windows_wheels(contents, wheel_dir)
            config = json.loads(contents["server/config/venv.json.example"])
            for tool in ("uv", "conda"):
                pins = config["pdf2zh_next"][tool]["packages"]
                self.assertIn("pdf2zh_next==2.10.2+yk.17", pins)
                self.assertIn("BabelDOC==0.8.2+yk.15", pins)
                self.assertNotIn("BabelDOC==0.7.1", pins)
            self.assertEqual(set(config), {"pdf2zh_next"})
            self.assertEqual(len(config["pdf2zh_next"]["wheels"]), 2)
            for name in config["pdf2zh_next"]["wheels"].values():
                self.assertEqual(contents["server/wheels/" + name], name.encode("ascii"))
            self.assertNotIn("server/wheels/private.whl", contents)
            (wheel_dir / name).write_bytes(b"damaged")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                package.add_windows_wheels({"server/config/venv.json.example": original}, wheel_dir)

    def test_distribution_contains_only_next_engine_files(self):
        files = package.package_contents(Path(__file__).resolve().parents[2])
        self.assertIn('server/utils/next_engine.py', files)
        self.assertFalse(any('wenyi' in name for name in files))
        for name in ('server/utils/legacy_engine.py', 'server/utils/pdf2zh_font_retry.py',
                     'server/config.yaml', 'server/config/config.json.example'):
            self.assertNotIn(name, files)

    def test_private_files_are_excluded_even_if_tracked_and_local_data_is_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(['git', 'init', '-q', str(root)], check=True)
            private = ['server/.env', 'server/.env.production', 'server/config/config.json',
                       'server/config/account_pools.json', 'server/doc/private.md',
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

    def test_declared_release_files_are_packaged_without_staging(self):
        cases = (
            {'server/utils/account_pool.py', 'server/doc/account-pools.md',
             'server/config/account_pools.json.example', 'server/config/account_pools.multi.json.example',
             'server/config/account_pools.six-pools.json.example'},
            {'server/utils/next_engine.py', 'server/utils/translation_outputs.py'},
            {'server/Start-Server-Linux.desktop', 'server/Start-Server-Windows.cmd',
             'server/Start-Server-macOS.command'},
        )
        for untracked in cases:
            with self.subTest(files=sorted(untracked)), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                subprocess.run(['git', 'init', '-q', str(root)], check=True)
                public = package.REQUIRED | untracked
                for name in public:
                    path = root / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text('fixture')
                subprocess.run(
                    ['git', 'add', '--', *sorted(public - untracked)], cwd=root, check=True
                )
                private = root / 'server/utils/local.py'
                private.parent.mkdir(parents=True, exist_ok=True)
                private.write_text('private_untracked = True\n')
                status_command = ['git', 'status', '--porcelain', '--', 'server']
                before = subprocess.check_output(status_command, cwd=root)
                output = root / 'dist/server.zip'
                try:
                    package.build(root, output)
                except ValueError as error:
                    self.fail(f'Declared release files must not require staging: {error}')
                with zipfile.ZipFile(output) as archive:
                    for name in untracked:
                        self.assertIn(name, archive.namelist())
                        self.assertEqual(archive.read(name), b'fixture')
                    self.assertNotIn('server/utils/local.py', archive.namelist())
                self.assertEqual(subprocess.check_output(status_command, cwd=root), before)
                self.assertEqual(private.read_text(), 'private_untracked = True\n')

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
            runtime.parent.mkdir(exist_ok=True)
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
