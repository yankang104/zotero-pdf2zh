import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SERVER = Path(__file__).resolve().parents[2] / "server"


class LauncherTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("uv"), "requires uv and Python 3.12")
    def test_launch_from_another_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "中文 & PDF Server"
            folder.mkdir()
            windows = os.name == "nt"
            name = "Start-Server-Windows.cmd" if windows else "Start-Server-macOS.command"
            launcher = folder / name
            shutil.copy2(SERVER / name, launcher)
            for legacy in ("Start-Server.cmd", "Start-Server.command"):
                shutil.copy2(SERVER / legacy, folder / legacy)
            # This fixture checks cwd, argument forwarding and Python selection,
            # not installation of the real Server's third-party dependencies.
            (folder / "requirements.txt").write_text("", encoding="utf-8")
            for module in ("flask", "toml", "pypdf", "pymupdf", "packaging"):
                (folder / f"{module}.py").write_text("", encoding="utf-8")
            (folder / "server.py").write_text(
                "import json, os, sys\n"
                "from pathlib import Path\n"
                "Path('probe.json').write_text(json.dumps([os.getcwd(), sys.argv[1:], list(sys.version_info[:2])]))\n"
                "sys.exit(7)\n",
                encoding="utf-8",
            )
            if windows:
                cmd = f'cmd.exe /d /s /c ""{launcher}" --port=8891"'
            else:
                cmd = ["/bin/sh", str(launcher), "--port=8891"]
            result = subprocess.run(
                cmd, cwd=tmp, env=dict(os.environ, UV_OFFLINE="true"),
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, timeout=45,
            )
            self.assertEqual(result.returncode, 7, result.stdout.decode(errors="replace"))
            cwd, args, version = json.loads((folder / "probe.json").read_text())
            self.assertEqual(Path(cwd).resolve(), folder.resolve())
            self.assertEqual(args, ["--reuse-running", "--update-mode=notify", "--port=8891"])
            self.assertEqual(version, [3, 12])


@unittest.skipIf(os.name == "nt", "POSIX fake uv fixture")
class ManualUvRequirementTests(unittest.TestCase):
    def test_missing_uv_fails_without_launching_server(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            # Keep dirname available while isolating uv from the runner's
            # system, Homebrew and user installation directories.
            tools = folder / 'bin'
            tools.mkdir()
            (tools / 'dirname').symlink_to(shutil.which('dirname'))
            launcher = SERVER / 'Start-Server.command'
            (folder / launcher.name).write_text(
                launcher.read_text(encoding='utf-8').replace(':/opt/homebrew/bin:/usr/local/bin', ''),
                encoding='utf-8',
            )
            (folder / "server.py").touch()
            (folder / "requirements.txt").touch()
            result = subprocess.run(["/bin/sh", str(folder / "Start-Server.command"), "--port=8891"],
                env=dict(os.environ, PATH=str(tools), HOME=str(folder)),
                stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertIn("未找到 uv", result.stderr.decode(errors="replace"))
