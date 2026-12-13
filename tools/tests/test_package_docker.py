from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]


class DockerPackageTests(unittest.TestCase):
    def setUp(self):
        self.release = Path(self.enterContext(TemporaryDirectory())) / 'release'
        self.release.mkdir()
        self.server = self.release / 'server.zip'
        self.output = self.release / 'docker.zip'
        self.files = {
            'server/server.py': b'print("release snapshot")',
            'server/requirements.txt': b'toml',
            'server/config/config.json.example': b'{}',
            'server/config/config.toml.example': b'',
            'server/config/venv.json.example': b'{}',
            'server/utils/engine_sources.py': b'print("engine pin")',
            'server/wheels/fixture.whl': b'\x00\xff',
        }

    def package(self):
        with ZipFile(self.server, 'w') as archive:
            for name, data in self.files.items():
                archive.writestr(name, data)
        return subprocess.run(
            [sys.executable, str(ROOT / 'docker/package_docker.py'), 'release/server.zip'],
            cwd=self.release.parent, capture_output=True,
        )

    def test_both_compose_projects_share_exact_release_snapshot(self):
        result = self.package()
        self.assertEqual(result.returncode, 0, result.stderr)
        deployment = {
            '.dockerignore', 'docker/Dockerfile', 'docker/docker-compose.yaml',
            'docker/update.sh', 'docker/update.ps1', 'docker/README.md',
            'docker2/Dockerfile', 'docker2/docker-compose.yaml',
            'docker2/docker-compose.dev.yaml', 'docker2/README.md',
        }
        with ZipFile(self.output) as archive:
            self.assertCountEqual(archive.namelist(), deployment | self.files.keys())
            for name, data in self.files.items():
                self.assertEqual(archive.read(name), data, name)
            self.assertNotIn(b'\r', archive.read('docker/update.sh'))
            self.assertEqual(archive.getinfo('docker/update.sh').external_attr >> 16, 0o100755)

    def test_missing_engine_or_invalid_path_preserves_previous_release(self):
        self.output.write_bytes(b'previous release')
        for name in (None, 'docker/.env', 'server/../docker/Dockerfile', 'server/..\\docker/.env'):
            with self.subTest(name=name):
                original = self.files.copy()
                if name is None:
                    del self.files['server/utils/engine_sources.py']
                else:
                    self.files[name] = b'invalid'
                result = self.package()
                self.assertEqual(result.returncode, 1, result.stderr)
                expected = (name or 'server/utils/engine_sources.py').replace('\\', '/')
                self.assertIn(expected.encode(), result.stderr.replace(b'\\', b'/'))
                self.assertEqual(self.output.read_bytes(), b'previous release')
                self.files = original
