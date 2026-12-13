"""Resolve the YK release pins for the installer, Docker and the warmup scripts."""

import argparse
import json
from pathlib import Path
import platform
import subprocess
import sys
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
WHEEL_DIR = ROOT / "wheels"
CONFIG = json.loads((ROOT / "config/venv.json.example").read_text(encoding="utf-8"))
NEXT_RELEASE = CONFIG["pdf2zh_next"]
REPOSITORIES = {"pdf2zh_next": "PDFMathTranslate-next", "BabelDOC": "BabelDOC"}


def release_url(pin, *, source=False):
    name, version = pin.split("==")
    tag = "v" + version.replace("+", "-")
    repo = "https://github.com/yankang104/" + REPOSITORIES[name]
    if source:
        return f"{repo}/archive/refs/tags/{tag}.tar.gz"
    return f"{repo}/releases/download/{tag}/{quote(NEXT_RELEASE['wheels'][pin])}"


def windows_x64_cp312(python=None):
    if sys.platform != "win32":
        return False
    if python is None:
        return sys.implementation.cache_tag == "cpython-312" and platform.machine().lower() in ("amd64", "x86_64")
    return subprocess.check_output(
        [str(python), "-I", "-c", "import sys, sysconfig; print(sys.implementation.cache_tag, sysconfig.get_platform())"],
        text=True,
    ).strip() == "cpython-312 win-amd64"


def install_sources(requirements, python=None):
    """Resolve only the two YK pins. Other engine choices and user extras stay intact."""
    result = []
    for pin in requirements:
        if pin not in NEXT_RELEASE["wheels"]:
            result.append(pin)
            continue
        name = pin.split("==")[0]
        if name == "BabelDOC" and not windows_x64_cp312(python):
            result.append(f"{name} @ {release_url(pin, source=True)}")
            continue
        filename = NEXT_RELEASE["wheels"][pin]
        path = WHEEL_DIR / filename
        url = path.as_uri() if path.is_file() else release_url(pin)
        result.append(f"{name} @ {url}#sha256={NEXT_RELEASE['sha256'][filename]}")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manager", choices=("uv", "conda"), default="uv")
    parser.add_argument("--engine", choices=("pdf2zh_next", "pdf2zh"), default="pdf2zh_next")
    parser.add_argument("--engines-only", action="store_true")
    args = parser.parse_args()
    packages = CONFIG[args.engine][args.manager]["packages"]
    if args.engines_only:
        packages = [pin for pin in packages if pin in NEXT_RELEASE["wheels"]]
    print(*install_sources(packages), sep="\n")
