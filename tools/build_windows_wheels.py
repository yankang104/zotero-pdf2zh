"""Package the two YK engines from sibling checkouts and an already-built _rust_il.pyd."""

import argparse
from contextlib import chdir
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import tomllib
from zipfile import ZipFile

from package_server import ROOT

WINDOWS_WHEELS = json.loads(
    (ROOT / 'server/config/venv.json.example').read_text(encoding='utf-8')
)['pdf2zh_next']['wheels']


NATIVE_HOOK = """from hatchling.builders.hooks.plugin.interface import BuildHookInterface

class CustomBuildHook(BuildHookInterface):
    def initialize(self, version, build_data):
        build_data["pure_python"] = False
        build_data["infer_tag"] = True
"""

NATIVE_TARGET = """
[tool.hatch.build.targets.wheel]
only-include = ["babeldoc", "rust/parser_core/assets/font_runtime"]
artifacts = ["babeldoc/_rust_il.pyd"]
[tool.hatch.build.hooks.custom]
"""


def build_engine(workspace, staging, output, pin):
    from hatchling.build import build_wheel

    project, version = pin.split("==")
    module = project.lower()
    source = workspace / ("BabelDOC" if module == "babeldoc" else "PDFMathTranslate-next")
    metadata = (source / "pyproject.toml").read_text(encoding="utf-8")
    info = tomllib.loads(metadata)["project"]
    original = info["version"]
    if original != version:
        raise ValueError(f"{source.name} has version {original}, expected {pin}")
    for name in ("README.md", "LICENSE"):
        shutil.copyfile(source / name, staging / name)

    files = [p for p in (source / module).rglob("*") if p.suffix in {".py", ".md", ".png", ".yaml"}]
    if module == "babeldoc":
        files.append(source / module / "_rust_il.pyd")
        files.extend((source / "rust/parser_core/assets/font_runtime").glob("LICENSE-ADOBE-*.txt"))
        metadata = metadata.replace('requires = ["maturin==1.15.0"]', 'requires = ["hatchling==1.33.0"]')
        metadata = metadata.replace('build-backend = "maturin"', 'build-backend = "hatchling.build"')
        metadata += NATIVE_TARGET
        (staging / "hatch_build.py").write_text(NATIVE_HOOK, encoding="utf-8")
    else:
        babeldoc, = (item for item in WINDOWS_WHEELS if item.startswith("BabelDOC=="))
        if babeldoc.lower() not in info["dependencies"]:
            raise ValueError(f"Next must require {babeldoc}")

    for path in files:
        target = staging / path.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
    (staging / "pyproject.toml").write_text(metadata, encoding="utf-8")
    with chdir(staging):
        filename = build_wheel(str(output))
    if filename != WINDOWS_WHEELS[pin]:
        raise ValueError(f"Unexpected wheel tag for the Windows x64 CPython 3.12 release: {filename}")
    wheel = output / filename
    with ZipFile(wheel) as archive:
        for path in files:
            name = path.relative_to(source).as_posix()
            if archive.read(name) != (staging / name).read_bytes():
                raise ValueError(f"Wheel contents differ from the staged file: {name}")
    return f"{hashlib.sha256(wheel.read_bytes()).hexdigest()}  {filename}"


def build(workspace, output):
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    sums = []
    for pin in WINDOWS_WHEELS:
        with tempfile.TemporaryDirectory() as staging:
            sums.append(build_engine(workspace.resolve(), Path(staging), output, pin))
    (output / "SHA256SUMS.txt").write_text("\n".join(sorted(sums, key=lambda line: line.split()[1])) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=ROOT.parent)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/wheels")
    args = parser.parse_args()
    build(args.workspace, args.output)
