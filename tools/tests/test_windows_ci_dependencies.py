import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]


def dependency_step():
    lines = (ROOT / '.github/workflows/windows-env-ci.yml').read_text(encoding='utf-8').splitlines()
    for index, line in enumerate(lines):
        if line.strip() != 'run: |':
            continue
        indent = len(line) - len(line.lstrip())
        body = []
        for following in lines[index + 1:]:
            if following.strip() and len(following) - len(following.lstrip()) <= indent:
                break
            body.append(following)
        if any('pip install' in item and 'server/requirements.txt' in item for item in body):
            width = min(len(item) - len(item.lstrip()) for item in body if item.strip())
            return '\n'.join(item[width:] for item in body)
    raise AssertionError('No Windows Server dependency installation step found')


@unittest.skipUnless(
    os.name == 'nt' and sys.version_info[:2] == (3, 12)
    and platform.machine().lower() in ('amd64', 'x86_64'),
    'Windows CI uses x64 CPython 3.12',
)
class WindowsCiDependencyTests(unittest.TestCase):
    def run_step(self, *, fail_resolver=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'server/config/venv.json.example'
            config.parent.mkdir(parents=True)
            shutil.copyfile(ROOT / 'server/config/venv.json.example', config)
            (root / 'server/requirements.txt').write_text('', encoding='utf-8')
            resolver = root / 'server/utils/engine_sources.py'
            resolver.parent.mkdir()
            if fail_resolver:
                resolver.write_text('raise SystemExit(23)\n', encoding='utf-8')
            else:
                shutil.copyfile(ROOT / 'server/utils/engine_sources.py', resolver)
            fake_pip = root / 'fake-modules/pip'
            fake_pip.mkdir(parents=True)
            (fake_pip / '__init__.py').write_text('', encoding='utf-8')
            (fake_pip / '__main__.py').write_text(
                'import json, os, sys\n'
                'from pathlib import Path\n'
                'Path(os.environ["PIP_CAPTURE"]).write_text(json.dumps(sys.argv[1:]), encoding="utf-8")\n',
                encoding='utf-8',
            )
            capture = root / 'pip-arguments.json'
            environment = dict(
                os.environ,
                PATH=str(Path(sys.executable).parent) + os.pathsep + os.environ['PATH'],
                PYTHONPATH=str(fake_pip.parent),
                PYTHONUTF8='1',
                PYTHONDONTWRITEBYTECODE='1',
                PIP_CAPTURE=str(capture),
            )
            result = subprocess.run(
                ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', dependency_step()],
                cwd=root, env=environment, stdin=subprocess.DEVNULL,
                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=30,
            )
            arguments = json.loads(capture.read_text(encoding='utf-8')) if capture.exists() else None
            return result, arguments

    def test_windows_ci_installs_verified_release_wheels_not_pypi_local_versions(self):
        result, arguments = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNotNone(arguments)
        release = json.loads((ROOT / 'server/config/venv.json.example').read_text(encoding='utf-8'))['pdf2zh_next']
        for name, repository in (('pdf2zh_next', 'PDFMathTranslate-next'), ('BabelDOC', 'BabelDOC')):
            with self.subTest(engine=name):
                sources = [argument for argument in arguments if argument.startswith(name + ' @ ')]
                self.assertEqual(len(sources), 1, arguments)
                self.assertTrue(sources[0].startswith(
                    f'{name} @ https://github.com/yankang104/{repository}/releases/download/'
                ), sources[0])
                filename = next(value for pin, value in release['wheels'].items() if pin.startswith(name + '=='))
                self.assertTrue(sources[0].endswith('#sha256=' + release['sha256'][filename]))
                self.assertFalse(any(argument.startswith(name + '==') for argument in arguments))

    def test_resolver_failure_stops_before_pip_installation(self):
        result, arguments = self.run_step(fail_resolver=True)
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertIsNone(arguments)
