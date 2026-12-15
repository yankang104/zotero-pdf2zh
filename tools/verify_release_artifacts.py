#!/usr/bin/env python3
"""Verify the built release pair and exercise the packaged Server offline."""
import argparse
import ast
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from package_server import ROOT, add_windows_wheels, package_contents, server_manifest, verify_runtime_modules

RELEASES_URL = 'https://github.com/yankang104/zotero-pdf2zh/releases'
EDITOR_ASSETS = (
    'content/llmApiEditor.xhtml',
    'content/llmApiEditorEnhancements.js',
)


def read_archive(path):
    with ZipFile(path) as archive:
        files = {}
        for entry in archive.infolist():
            if entry.is_dir():
                continue
            if entry.filename in files:
                raise ValueError(f'{path.name} contains duplicate member {entry.filename}')
            files[entry.filename] = archive.read(entry)
        return files


def compare_contents(kind, actual, expected):
    difference = sorted(actual.keys() ^ expected.keys())
    if difference:
        raise ValueError(f'{kind} has unexpected or missing files: {", ".join(difference)}')
    mismatch = next((name for name in sorted(expected) if expected[name] != actual[name]), None)
    if mismatch is not None:
        raise ValueError(f'{kind} has stale or different contents for {mismatch}')


def verify_xpi(root, xpi, version):
    package = json.loads((root / 'plugin/package.json').read_text(encoding='utf-8'))
    if package['version'] != version:
        raise ValueError(f'Plugin package version {package["version"]} does not match tag v{version}')
    addon_id = package['config']['addonID']
    addon_ref = package['config']['addonRef']
    files = read_archive(xpi)
    if 'manifest.json' not in files:
        raise ValueError('XPI does not contain manifest.json')
    manifest = json.loads(files['manifest.json'])
    if manifest.get('applications', {}).get('zotero', {}).get('id') != addon_id:
        raise ValueError(f'XPI ID does not match {addon_id}')
    channel = 'update-beta.json' if '-' in version else 'update.json'
    if manifest['applications']['zotero'].get('update_url') != f'{RELEASES_URL}/download/yk-updates/{channel}':
        raise ValueError('XPI update URL does not point to the YK update channel')
    if manifest.get('version') != version:
        raise ValueError(f'XPI version {manifest.get("version")} does not match tag v{version}')
    required = {'bootstrap.js', f'content/scripts/{addon_ref}.js', *EDITOR_ASSETS}
    if missing := required - files.keys():
        raise ValueError(f'XPI is missing required files: {", ".join(sorted(missing))}')

    staged = xpi.parent / 'addon'
    compare_contents('XPI', files, {
        path.relative_to(staged).as_posix(): path.read_bytes()
        for path in staged.rglob('*') if path.is_file()
    })
    # The scaffold only substitutes the namespace in these two editor assets.
    for name in EDITOR_ASSETS:
        source = (root / 'plugin/addon' / name).read_text(encoding='utf-8')
        expected = source.replace('__addonRef__', addon_ref)
        if files[name].decode('utf-8').replace('\r\n', '\n') != expected:
            raise ValueError(f'XPI has stale editor asset {name}')
    return addon_id


def verify_server_zip(root, server_zip, version, wheel_dir=None):
    files = read_archive(server_zip)
    if 'server/server.py' not in files:
        raise ValueError('Server ZIP does not contain server/server.py')
    tree = ast.parse(files['server/server.py'], filename='server/server.py')
    versions = [
        node.value.value for node in tree.body
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant)
        and any(isinstance(target, ast.Name) and target.id == '__version__' for target in node.targets)
    ]
    if versions != [version]:
        raise ValueError(f'Server ZIP version {versions} does not match tag v{version}')
    manifest = json.loads(server_zip.with_suffix('.manifest.json').read_text(encoding='utf-8'))
    if manifest != server_manifest(server_zip, files):
        raise ValueError('Server manifest does not match server.zip')
    verify_runtime_modules(files)
    expected = package_contents(root)
    if wheel_dir is not None:
        add_windows_wheels(expected, wheel_dir)
    compare_contents('Server ZIP', files, expected)
    return files


def verify_update_manifests(xpi, addon_id, version):
    digest = 'sha512:' + hashlib.sha512(xpi.read_bytes()).hexdigest()
    link = f'{RELEASES_URL}/download/v{version}/{xpi.name}'
    for name in ('update.json', 'update-beta.json'):
        manifest = json.loads(xpi.with_name(name).read_text(encoding='utf-8'))
        updates = manifest['addons'][addon_id]['updates']
        if len(updates) != 1 or updates[0].get('version') != version or (
            updates[0].get('update_hash') != digest or updates[0].get('update_link') != link
        ):
            raise ValueError(f'{name} does not reference the verified XPI')


def smoke_server(files, version):
    with TemporaryDirectory(prefix='pdf2zh-release-smoke-') as directory:
        root = Path(directory)
        # These paths have already matched the allowlisted checkout inputs.
        for name, data in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        script = Path(__file__).with_name('smoke_packaged_server.py')
        subprocess.run(
            [sys.executable, '-I', '-B', '-X', 'utf8', str(script), str(root / 'server'), version],
            cwd=root / 'server', check=True, timeout=30,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--xpi', required=True, type=Path)
    parser.add_argument('--server-zip', required=True, type=Path)
    parser.add_argument('--wheel-dir', type=Path)
    args = parser.parse_args()
    version = args.tag.removeprefix('v')
    try:
        addon_id = verify_xpi(ROOT, args.xpi, version)
        verify_update_manifests(args.xpi, addon_id, version)
        files = verify_server_zip(ROOT, args.server_zip, version, args.wheel_dir)
        smoke_server(files, version)
    except (BadZipFile, OSError, ValueError, KeyError, SyntaxError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'Release artifact verification failed: {exc}\n')
    print(f'Verified {args.xpi.name} and {args.server_zip.name} for {args.tag}')


if __name__ == '__main__':
    main()
