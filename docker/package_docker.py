#!/usr/bin/env python3
"""Build docker.zip beside a release server.zip using its exact Server snapshot."""
import argparse
from pathlib import Path
from stat import S_ISLNK
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
DEPLOYMENT = (
    '.dockerignore', 'docker/Dockerfile', 'docker/docker-compose.yaml',
    'docker/README.md', 'docker/update.sh', 'docker/update.ps1',
    'docker2/Dockerfile', 'docker2/docker-compose.yaml',
    'docker2/docker-compose.dev.yaml', 'docker2/README.md',
)
REQUIRED = {
    'server/server.py', 'server/requirements.txt', 'server/utils/engine_sources.py',
    'server/config/config.json.example', 'server/config/config.toml.example',
    'server/config/venv.json.example',
}


def copy_server(source, archive):
    names = set()
    for entry in source.infolist():
        name = entry.filename
        if entry.is_dir():
            continue
        if (not name.startswith('server/') or '\\' in entry.orig_filename or ':' in name
                or any(part in ('', '.', '..') for part in name.split('/'))
                or S_ISLNK(entry.external_attr >> 16) or name in names):
            raise ValueError(f'Invalid or duplicate Server file: {entry.orig_filename}')
        names.add(name)
        archive.writestr(entry, source.read(entry), compress_type=ZIP_DEFLATED)
    if missing := REQUIRED - names:
        raise ValueError('Missing Server files: ' + ', '.join(sorted(missing)))


def build(server_zip):
    output = server_zip.with_name('docker.zip')
    if output == server_zip:
        raise ValueError('Input and output must be different files')
    with TemporaryDirectory(dir=output.parent) as work:
        temporary = Path(work) / output.name
        with ZipFile(server_zip) as source, ZipFile(temporary, 'w', ZIP_DEFLATED) as archive:
            copy_server(source, archive)
            for name in DEPLOYMENT:
                path = ROOT / name
                data = path.read_bytes()
                if name.endswith('.sh'):
                    data = data.replace(b'\r\n', b'\n')
                entry = ZipInfo.from_file(path, arcname=name)
                entry.create_system = 3
                entry.external_attr = (0o100755 if name.endswith('.sh') else 0o100644) << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
        with ZipFile(temporary) as check:
            if bad := check.testzip():
                raise ValueError(f'Archive verification failed: {bad}')
        temporary.replace(output)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('server_zip', type=Path)
    args = parser.parse_args()
    try:
        print(f'Built {build(args.server_zip)}')
    except (BadZipFile, OSError, ValueError) as exc:
        parser.exit(1, f'Docker packaging failed: {exc}\n')
