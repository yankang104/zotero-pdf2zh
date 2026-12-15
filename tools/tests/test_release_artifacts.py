import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from package_server import REQUIRED, build
from verify_release_artifacts import verify_server_zip, verify_update_manifests, verify_xpi


class ReleaseArtifactTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')

    def test_same_version_server_zip_cannot_pass_with_stale_runtime_source(self):
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True)
        for name in REQUIRED:
            self.write(name, 'fixture')
        self.write('server/server.py', '__version__ = "4.1.8"\nfrom utils import worker\n')
        self.write('server/utils/worker.py', 'task_mode = "old"\n')
        subprocess.run(['git', 'add', 'server'], cwd=self.root, check=True)
        archive = self.root / 'server.zip'
        build(self.root, archive)
        verify_server_zip(self.root, archive, '4.1.8')

        self.write('server/utils/worker.py', 'task_mode = "current"\n')
        with self.assertRaisesRegex(ValueError, r'server/utils/worker\.py'):
            verify_server_zip(self.root, archive, '4.1.8')

    def test_server_zip_requires_the_packagers_matching_manifest(self):
        subprocess.run(['git', 'init', '-q', str(self.root)], check=True)
        for name in REQUIRED:
            self.write(name, 'fixture')
        self.write('server/server.py', '__version__ = "4.1.8"\n')
        subprocess.run(['git', 'add', 'server'], cwd=self.root, check=True)
        archive = self.root / 'server.zip'
        build(self.root, archive)
        self.write('server.manifest.json', '{"files": [], "sha256": "different"}')
        with self.assertRaisesRegex(ValueError, 'Server manifest'):
            verify_server_zip(self.root, archive, '4.1.8')

    def test_same_version_xpi_must_match_identity_and_current_editor(self):
        pkg = {'version': '4.1.8', 'config': {'addonID': 'fork@example.invalid', 'addonRef': 'pdf2zh-yk'}}
        self.write('plugin/package.json', json.dumps(pkg))
        fixture = {
            'manifest.json': json.dumps({
                'version': '4.1.8', 'applications': {'zotero': {
                    'id': 'fork@example.invalid',
                    'update_url': 'https://github.com/yankang104/zotero-pdf2zh/releases/download/yk-updates/update.json',
                }},
            }),
            'content/llmApiEditor.xhtml': '<panel id="pdf2zh-yk">Current editor</panel>\n',
            'content/llmApiEditorEnhancements.js': '// Current editor logic\n',
            'bootstrap.js': '// Bootstrap fixture\n',
            'content/scripts/pdf2zh-yk.js': '// Compiled fixture\n',
        }
        self.write('plugin/addon/content/llmApiEditor.xhtml', '<panel id="__addonRef__">Current editor</panel>\n')
        self.write('plugin/addon/content/llmApiEditorEnhancements.js', fixture['content/llmApiEditorEnhancements.js'])
        xpi = self.root / 'plugin/build/plugin.xpi'

        def build_xpi(files):
            for name, content in files.items():
                self.write(f'plugin/build/addon/{name}', content)
            with ZipFile(xpi, 'w') as archive:
                for name in files:
                    archive.write(xpi.parent / 'addon' / name, name)

        build_xpi(fixture)
        verify_xpi(self.root, xpi, '4.1.8')
        build_xpi({
            **fixture,
            'manifest.json': fixture['manifest.json'].replace('fork@example.invalid', 'upstream@example.invalid'),
        })
        with self.assertRaisesRegex(ValueError, 'XPI ID'):
            verify_xpi(self.root, xpi, '4.1.8')
        build_xpi({
            **fixture, 'manifest.json': fixture['manifest.json'].replace('download/yk-updates/', 'latest/download/'),
        })
        with self.assertRaisesRegex(ValueError, 'update URL'):
            verify_xpi(self.root, xpi, '4.1.8')
        build_xpi({**fixture, 'content/llmApiEditor.xhtml': '<panel id="pdf2zh-yk">Old editor</panel>\n'})
        with self.assertRaisesRegex(ValueError, r'content/llmApiEditor\.xhtml'):
            verify_xpi(self.root, xpi, '4.1.8')

    def test_both_manifests_must_link_to_the_same_versioned_xpi(self):
        xpi = self.root / 'zotero-pdf-2-zh.xpi'
        xpi.write_bytes(b'test build')
        update = {
            'version': '4.2.5',
            'update_hash': 'sha512:' + hashlib.sha512(xpi.read_bytes()).hexdigest(),
            'update_link': 'https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/' + xpi.name,
        }
        manifest = {'addons': {'test-id': {'updates': [update]}}}
        for name in ('update.json', 'update-beta.json'):
            self.write(name, json.dumps(manifest))
        verify_update_manifests(xpi, 'test-id', '4.2.5')
        update['update_link'] = update['update_link'].replace('v4.2.5', 'v4.2.4')
        self.write('update-beta.json', json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, 'update-beta.json'):
            verify_update_manifests(xpi, 'test-id', '4.2.5')
