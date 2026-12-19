import hashlib
from io import BytesIO
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


class FetchReleaseWheelsTests(unittest.TestCase):
    def test_fetches_both_pinned_windows_wheels_even_on_linux(self):
        tools = Path(__file__).resolve().parents[1]
        with patch.object(sys, 'path', [str(tools), *sys.path]):
            from fetch_release_wheels import fetch, NEXT_RELEASE

        urls = []

        def download(url, *, timeout):
            urls.append(url)
            return BytesIO(b'verified')

        pins = {name: hashlib.sha256(b'verified').hexdigest() for name in NEXT_RELEASE['wheels'].values()}
        with tempfile.TemporaryDirectory() as folder, patch.dict(NEXT_RELEASE['sha256'], pins):
            root = Path(folder) / 'wheels'
            fetch(root, download)
            self.assertEqual({p.name for p in root.iterdir()}, set(pins))
            self.assertCountEqual(urls, [
                'https://github.com/yankang104/BabelDOC/releases/download/v0.8.2-yk.11/babeldoc-0.8.2%2Byk.11-cp312-cp312-win_amd64.whl',
                'https://github.com/yankang104/PDFMathTranslate-next/releases/download/v2.10.2-yk.13/pdf2zh_next-2.10.2%2Byk.13-py3-none-any.whl',
            ])
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                fetch(root, lambda *args, **kwargs: BytesIO(b'damaged'))
            self.assertTrue(all(p.read_bytes() == b'verified' for p in root.iterdir()))
