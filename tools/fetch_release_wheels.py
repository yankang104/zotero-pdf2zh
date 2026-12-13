"""Download the two pinned YK wheels for bundling, independent of the build host."""

import argparse
import hashlib
from pathlib import Path
import sys
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from utils.engine_sources import NEXT_RELEASE, release_url


def fetch(directory, download=urlopen):
    directory.mkdir(parents=True, exist_ok=True)
    for pin, name in NEXT_RELEASE['wheels'].items():
        with download(release_url(pin), timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != NEXT_RELEASE['sha256'][name]:
            raise ValueError(f'SHA-256 mismatch: {name}')
        (directory / name).write_bytes(data)
        print(f'Verified {name}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    fetch(parser.parse_args().directory)
