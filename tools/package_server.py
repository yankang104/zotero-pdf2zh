#!/usr/bin/env python3
"""Build a Server archive from tracked and declared release files; never delete user data."""
import argparse
import ast
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = {'server.py', 'requirements.txt', 'INSTALL.txt', 'index.html', 'favicon.svg', 'bo.mp3',
              'notice.json', 'manage_packages.py', 'update_packages.py'}
UNIX_LAUNCHERS = {'Start-Server.command', 'Start-Server.desktop', 'Start-Server-macOS.command', 'Start-Server-Linux.desktop'}
LAUNCHERS = UNIX_LAUNCHERS | {'Start-Server.cmd', 'Start-Server-Windows.cmd'}
ROOT_FILES.update(LAUNCHERS)
EXAMPLES = {'config.json.example', 'config.toml.example', 'venv.json.example',
            'account_pools.json.example', 'account_pools.multi.json.example', 'account_pools.six-pools.json.example'}
RELEASE_UTILS = {
    'account_pool.py',
    'asset_warmup.py', 'doctor_service.py', 'engine_sources.py', 'engine_standby.py', 'failover.py', 'legacy_engine.py',
    'log_tee.py', 'logging_setup.py', 'next_engine.py', 'port_discovery.py',
    'server_prefs.py', 'table_native.py', 'translation_outputs.py',
}
REQUIRED = {'server/server.py', 'server/requirements.txt', 'server/INSTALL.txt', 'server/index.html',
            'server/doc/account-pools.md'} | {
    'server/config/' + name for name in EXAMPLES} | {'server/' + name for name in LAUNCHERS} | {
    'server/utils/' + name for name in RELEASE_UTILS}


def allowed(name):
    path = PurePosixPath(name)
    parts = path.parts
    if len(parts) < 2 or parts[0] != 'server':
        return False
    if any(part.startswith('.') or part == '__pycache__' for part in parts):
        return False
    if len(parts) == 2:
        return parts[1] in ROOT_FILES
    if parts[1] == 'doc':
        return name == 'server/doc/account-pools.md'
    if parts[1] == 'config':
        return len(parts) == 3 and parts[2] in EXAMPLES
    if parts[1] == 'utils':
        return path.suffix == '.py'
    if parts[1] == 'warmup':
        return len(parts) == 3 and parts[2] in {
            'install-with-conda.bat', 'install-with-conda.sh',
            'install-with-uv.bat', 'install-with-uv.sh'}
    return False


def package_contents(root):
    names = set(subprocess.check_output(
        ['git', 'ls-files', '-z', '--', 'server'], cwd=root
    ).decode('utf-8').split('\0')) | REQUIRED
    contents = {}
    for name in sorted(names):
        if not name or not allowed(name):
            continue
        source = root / name
        if source.is_symlink() or any((root / parent).is_symlink() for parent in Path(name).parents if parent != Path(".")):
            raise ValueError('Symlinks are not distributable: ' + name)
        if not source.exists():
            continue
        data = source.read_bytes()
        if source.suffix in {'.cmd', '.bat'}:
            data = data.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
        elif source.suffix in {'.sh', '.command', '.desktop'}:
            data = data.replace(b'\r\n', b'\n')
        contents[name] = data
    missing = REQUIRED - contents.keys()
    if missing:
        raise ValueError('Missing required release files: ' + ', '.join(sorted(missing)))
    return contents


def add_windows_wheels(contents, wheel_dir):
    """Include only the two binaries pinned by the release's source manifest."""
    release = json.loads(contents['server/config/venv.json.example'])['pdf2zh_next']
    for filename in release['wheels'].values():
        data = (wheel_dir / filename).read_bytes()
        if hashlib.sha256(data).hexdigest() != release['sha256'][filename]:
            raise ValueError(f'SHA-256 mismatch: {filename}')
        contents['server/wheels/' + filename] = data


def verify_runtime_modules(contents):
    """Check Server-owned imports, including those first used inside a job."""
    for name, data in contents.items():
        if not name.endswith('.py'):
            continue
        for node in ast.walk(ast.parse(data, filename=name)):
            if isinstance(node, ast.Import):
                modules = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0:
                if node.module == 'utils' and 'server/utils/__init__.py' not in contents:
                    modules = ['utils.' + alias.name for alias in node.names if alias.name != '*']
                else:
                    modules = [node.module or '']
            else:
                continue
            for module in modules:
                if module.startswith('utils.'):
                    prefix = 'server/' + module.replace('.', '/')
                    if prefix + '.py' not in contents and prefix + '/__init__.py' not in contents:
                        raise ValueError(f'{name} imports unpackaged module {module}')


def server_manifest(archive_path, contents):
    return {
        'files': [
            {'path': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
            for name, data in sorted(contents.items())
        ],
        'sha256': hashlib.sha256(archive_path.read_bytes()).hexdigest(),
    }


def build(root, output, *, wheel_dir=None):
    root, output = Path(root).resolve(), Path(output).resolve()
    contents = package_contents(root)
    if wheel_dir is not None:
        add_windows_wheels(contents, wheel_dir)
    verify_runtime_modules(contents)
    output.parent.mkdir(parents=True, exist_ok=True)
    # Atomic replacement: a failed build never replaces a previous valid ZIP.
    fd, temporary = tempfile.mkstemp(suffix='.zip', dir=output.parent)
    os.close(fd)
    try:
        with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, data in contents.items():
                source = wheel_dir / Path(name).name if name.startswith('server/wheels/') else root / name
                entry = zipfile.ZipInfo.from_file(source, arcname=name, strict_timestamps=False)
                entry.create_system = 3
                entry.external_attr = (0o100755 if source.name in UNIX_LAUNCHERS else 0o100644) << 16
                archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(temporary) as archive:
            if archive.testzip() or set(archive.namelist()) != contents.keys():
                raise ValueError('Archive verification failed')
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)
    manifest = output.with_suffix('.manifest.json')
    manifest.write_text(
        json.dumps(server_manifest(output, contents), indent=2) + '\n', encoding='utf-8'
    )
    print(f'Built {output}: {len(contents)} files. Manifest: {manifest}')
    return list(contents)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist/server.zip')
    parser.add_argument('--wheel-dir', type=Path, help='Bundle the Windows x64 CPython 3.12 YK wheel pair')
    args = parser.parse_args()
    build(ROOT, args.output.resolve(), wheel_dir=args.wheel_dir)
