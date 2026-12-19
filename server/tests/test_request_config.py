"""Provider switches must not inherit fields or credentials from another job."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch

import toml
from pypdf import PdfWriter
from utils.config import Config


class RequestConfigTest(unittest.TestCase):
    def test_rpm_is_request_scoped_and_overrides_saved_values(self):
        source = self.source('pdf2zh_next')
        with source.open('a') as stream:
            stream.write('\n[translation]\nrpm = 99\n')
        for config, expected in (
            (self.config(rpm=1, extra={'rpm': '123'}), 1),
            (self.config(), 0),
            (Config({'engine': 'pdf2zh_next', 'next_service': 'ModelScope', 'llm_api': {'rpm': 17}}), 17),
        ):
            with self.subTest(expected=expected), config.runtime_config_file(source) as runtime:
                settings = toml.load(runtime)
                self.assertEqual(settings['translation']['rpm'], expected)
                self.assertNotIn('rpm', settings['openaicompatible_detail'])
        self.assertEqual(toml.load(source)['translation']['rpm'], 99)

    def test_rpm_is_next_only(self):
        for engine in ('pdf2zh', 'wenyi'):
            with self.subTest(engine=engine), self.assertRaisesRegex(ValueError, 'RPM'):
                Config({'engine': engine, 'llm_api': {'service': 'deepseek', 'apiKey': 'test-key', 'rpm': 12}})

    def test_selected_next_worker_receives_only_the_requested_rpm(self):
        from utils import execute, next_engine

        _, env, model = self.next_launcher_fixture()
        settings = model.with_name('model.py')
        env.update(PATH=self.directory, PDF2ZH_RPM='99', ZOTERO_PDF2ZH_DELEGATED_NEXT='0')
        received = []

        def capture_worker(command, child_env, *args):
            self.assertNotIn('PDF2ZH_RPM', child_env)
            path = command[command.index('--config-file') + 1]
            received.append(toml.load(path)['translation']['rpm'])

        with (patch.dict(os.environ, env),
              patch.object(execute, '_execute_with_pipes', side_effect=capture_worker),
              patch.object(execute, '_execute_with_pty', side_effect=capture_worker)):
            for api in ({}, {'rpm': 8}):
                if api:
                    settings.write_text('class TranslationSettings:\n    rpm: int = 0\n')
                next_engine.run_next(
                    'paper.pdf', self.config(**api), SimpleNamespace(need_mono=True, need_dual=False, dual_mode='LR'),
                    None, args=SimpleNamespace(enable_venv=False, enable_winexe=False), manager=None,
                    job_output=self.directory, config_file=self.source('pdf2zh_next'), report=False,
                    runner=execute.execute_with_progress,
                )
        self.assertEqual(received, [0, 8])

    def test_qps_and_pool_are_parsed_once_without_correction(self):
        self.assertEqual(Config({'engine': 'pdf2zh_next'}).qps, 4)
        for key in ('qps', 'poolSize'):
            for value in [None, True, False, 'bad', 1.5, -1, '2.5', 0 if key == 'qps' else 1001]:
                with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                    Config({'engine': 'pdf2zh_next', key: value})
        for n in (0, 1, 2, 1000):
            for service in ('bing', 'openai'):
                config = Config({'engine': 'pdf2zh_next', 'next_service': service,
                                 'poolSize': str(n), 'qps': '10'})
                with config.runtime_config_file(self.source('pdf2zh_next')) as runtime:
                    self.assertEqual(toml.load(runtime)['translation']['pool_max_workers'], n or 'null')
                    self.assertEqual((config.pool_size, config.qps), (n, 10))

    def test_glossary_switches_override_stale_runtime_preferences(self):
        source = self.source('pdf2zh_next')
        with source.open('a') as stream:
            stream.write('\n[translation]\nsave_auto_extracted_glossary = true\nno_auto_extract_glossary = true\n')
        for enabled in (False, True):
            config = Config({'engine': 'pdf2zh_next', 'saveGlossary': enabled, 'disableGlossary': enabled})
            with self.subTest(enabled=enabled), config.runtime_config_file(source) as runtime:
                settings = toml.load(runtime)['translation']
                self.assertIs(settings['save_auto_extracted_glossary'], enabled)
                self.assertIs(settings['no_auto_extract_glossary'], enabled)

    @staticmethod
    def write_pdf(path):
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=200)
        writer.write(str(path))

    def test_typography_is_scoped_to_next_translation_requests(self):
        profile = {"caption": {"scale": 1.1, "latin_family": "serif"}}
        for value in (profile, json.dumps(profile)):
            cfg = Config({"engine": "pdf2zh_next", "typography": value})
            self.assertEqual(getattr(cfg, "typography", None), profile)
        self.assertFalse(Config({"engine": "pdf2zh_next"}).typography)
        self.assertFalse(Config({"engine": "pdf2zh", "typography": profile}).typography)
        with self.assertRaises(ValueError):
            Config({"engine": "pdf2zh_next", "typography": "[]"})

    def test_explicit_typography_reset_is_distinct_from_an_omitted_profile(self):
        self.assertIsNone(Config({"engine": "pdf2zh_next"}).typography)
        for value in ({}, "{}", ""):
            with self.subTest(value=value):
                self.assertEqual(Config({"engine": "pdf2zh_next", "typography": value}).typography, {})

    def test_translation_sends_an_explicit_empty_typography_to_next(self):
        import server

        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        translator.warmup = None
        source = self.source('pdf2zh_next')
        with source.open('a') as stream:
            stream.write('\n[translation]\ntypography = \'{"body":{"scale":0.85}}\'\n')
        for supplied in (False, True):
            config = Config({"engine": "pdf2zh_next", **({"typography": "{}"} if supplied else {})})
            config.dual = False
            config.output_dir = self.directory

            def execute(command, task_id, options, manager, child_env, **kwargs):
                if supplied:
                    self.assertIn('--typography', command)
                    self.assertEqual(command[command.index('--typography') + 1], '{}')
                else:
                    self.assertNotIn('--typography', command)
                self.write_pdf(Path(self.directory, 'paper.no_watermark.zh-CN.mono.pdf'))

            with self.subTest(supplied=supplied), \
                    patch.object(server, 'config_path', {'pdf2zh_next': str(source)}), \
                    patch.object(translator, '_args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                    patch.object(server, 'execute_with_progress', side_effect=execute):
                self.assertTrue(translator.translate_pdf_next('paper.pdf', config))

    def setUp(self):
        self.directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(redirect_stdout(StringIO()))

    def config(self, engine='pdf2zh_next', name='Research Gateway', extra=None, **kwargs):
        api = dict(apiType='openai-compatible', configMode='replace', apiUrl='https://example.test/v1',
                   apiKey='test-key', model='test-model', extraData=extra or {})
        api.update(kwargs)
        return Config(dict(engine=engine, service=name, next_service=name, llm_api=api))

    def source(self, engine):
        path = Path(self.directory) / ('settings.json' if engine == 'pdf2zh' else 'settings.toml')
        if engine == 'pdf2zh':
            data = {'translators': [{'name': 'openailiked', 'envs': {'OPENAILIKED_API_KEY': 'old-secret', 'old_field': 3}}]}
            path.write_text(json.dumps(data))
        else:
            path.write_text(toml.dumps({'openaicompatible_detail': {
                'openai_compatible_api_key': 'old-secret', 'openai_compatible_timeout': 99,
                'openai_compatible_enable_json_mode': True, 'old_field': 3}}))
        return path

    def provider(self, path, engine):
        if engine == 'pdf2zh':
            return json.loads(Path(path).read_text())['translators'][0]['envs']
        return toml.load(path)['openaicompatible_detail']

    def next_launcher_fixture(self):
        package = Path(self.directory, 'pdf2zh_next')
        config = package / 'config'
        config.mkdir(parents=True)
        (package / '__init__.py').write_text('', encoding='utf-8')
        (package / '__main__.py').write_text(
            '''
import argparse
from pathlib import Path

Path(__file__).with_name("full-engine-was-started").touch()
model = Path(__file__).parent / "config" / "translate_engine_model.py"
parser = argparse.ArgumentParser()
parser.add_argument("--openaicompatible", action="store_true")
if "openai_compatible_api_protocol:" in model.read_text():
    parser.add_argument("--openai-compatible-api-protocol")
parser.parse_args()
''', encoding='utf-8',
        )
        model = config / 'translate_engine_model.py'
        model.write_text(
            'class OpenAICompatibleSettings:\n    openai_compatible_api_protocol: str | None = None\n',
            encoding='utf-8',
        )
        (config / 'main.py').write_text(
            'def build_args_parser(field_name):\n    return field_name.replace("_", "-").lower()\n',
            encoding='utf-8',
        )
        env = {**os.environ, 'PYTHONPATH': self.directory}
        return [sys.executable, '-m', 'pdf2zh_next'], env, model

    def test_five_extra_fields_then_two_and_then_empty(self):
        for engine in ('pdf2zh', 'pdf2zh_next'):
            with self.subTest(engine=engine):
                path = self.source(engine)
                first = {f'field{i}': i for i in range(5)}
                self.config(engine, extra=first).update_config_file(path)
                self.config(engine, extra={'field0': False, 'field1': 0}).update_config_file(path)
                detail = self.provider(path, engine)
                self.assertIs(detail['field0'], False)
                self.assertEqual(detail['field1'], 0)
                for key in ('field2', 'field3', 'field4', 'old_field', 'openai_compatible_timeout', 'openai_compatible_enable_json_mode'):
                    self.assertNotIn(key, detail)
                self.config(engine, extra={}).update_config_file(path)
                self.assertFalse(any(key.startswith('field') for key in self.provider(path, engine)))

    def test_empty_key_does_not_reuse_saved_credential(self):
        for engine in ('pdf2zh', 'pdf2zh_next'):
            path = self.source(engine)
            key = 'OPENAILIKED_API_KEY' if engine == 'pdf2zh' else 'openai_compatible_api_key'
            config = self.config(engine, apiKey='')
            self.assertIsNone(config.detect_saved_credential_reuse(path))
            with config.runtime_config_file(path) as runtime:
                self.assertEqual(self.provider(runtime, engine)[key], '')

    def test_builtin_provider_replaces_optional_fields_too(self):
        path = Path(self.directory) / 'openai.toml'
        path.write_text(toml.dumps({'openai_detail': {'openai_api_key': 'old-secret',
            'openai_temperature': 0.8, 'openai_send_temprature': True, 'openai_enable_json_mode': True}}))
        config = Config({'engine': 'pdf2zh_next', 'next_service': 'openai', 'llm_api': {
            'configMode': 'replace', 'apiKey': 'new-key', 'model': 'model', 'extraData': {}}})
        config.update_config_file(path)
        self.assertEqual(toml.load(path)['openai_detail'], {'openai_api_key': 'new-key', 'openai_model': 'model', 'openai_base_url': ''})

    def test_parallel_jobs_keep_independent_settings_and_cleanup(self):
        for engine in ('pdf2zh', 'pdf2zh_next'):
            path = self.source(engine)
            before = path.read_bytes()
            barrier = Barrier(2)
            def job(name):
                config = self.config(engine, name=name, apiKey=name)
                with config.runtime_config_file(path) as runtime:
                    barrier.wait(timeout=5)
                    contents = Path(runtime).read_text()
                    self.assertIn(name, contents)
                    other = 'secret-b' if name == 'secret-a' else 'secret-a'
                    self.assertNotIn(other, contents)
                    return runtime
            with ThreadPoolExecutor(max_workers=2) as executor:
                paths = list(executor.map(job, ['secret-a', 'secret-b']))
            self.assertNotEqual(*paths)
            self.assertTrue(all(not Path(p).exists() for p in paths))
            self.assertEqual(path.read_bytes(), before)

    def test_failed_engine_still_cleans_private_config(self):
        path = self.source('pdf2zh_next')
        with self.assertRaises(RuntimeError):
            with self.config().runtime_config_file(path) as runtime:
                raise RuntimeError('engine failure')
        self.assertFalse(Path(runtime).exists())

    def test_legacy_partial_request_preserves_manually_saved_defaults(self):
        path = self.source('pdf2zh_next')
        config = Config({'engine': 'pdf2zh_next', 'next_service': 'openailiked'})
        with config.runtime_config_file(path) as runtime:
            self.assertEqual(self.provider(runtime, 'pdf2zh_next')['openai_compatible_api_key'], 'old-secret')
            self.assertEqual(self.provider(runtime, 'pdf2zh_next')['openai_compatible_timeout'], 99)

    def test_unknown_name_requires_explicit_interface(self):
        with self.assertRaises(ValueError):
            Config({'engine': 'pdf2zh_next', 'next_service': 'misspelled-service'})
        self.assertEqual(self.config().engine_service, 'openaicompatible')
        self.assertEqual(self.config('pdf2zh').engine_service, 'openailiked')

    def test_short_custom_service_name_is_preserved(self):
        for engine, api_type, adapter in (
            ('pdf2zh', 'openai-compatible', 'openailiked'),
            ('pdf2zh_next', 'openai-compatible', 'openaicompatible'),
            ('pdf2zh_next', 'openai-responses', 'openaicompatible'),
            ('pdf2zh_next', 'anthropic-messages', 'openaicompatible'),
        ):
            with self.subTest(engine=engine, api_type=api_type):
                config = self.config(engine, name='林夕', apiType=api_type)
                self.assertEqual(config.engine_service, adapter)
                self.assertEqual(config.service, '林夕')

    def test_blank_service_and_short_noncustom_name_keep_defaults(self):
        for engine, default in (('pdf2zh', 'bing'), ('pdf2zh_next', 'siliconflowfree')):
            with self.subTest(engine=engine):
                self.assertEqual(self.config(engine, name=' ').service, default)
                self.assertEqual(Config({'engine': engine, 'service': 'xy'}).service, default)

    def test_native_api_protocols_require_next(self):
        for protocol in ('openai-responses', 'anthropic-messages'):
            for engine in ('pdf2zh', 'wenyi'):
                with self.subTest(protocol=protocol, engine=engine):
                    with self.assertRaisesRegex(ValueError, 'pdf2zh_next'):
                        self.config(engine, apiType=protocol)
            self.assertEqual(
                self.config(apiType=protocol).engine_service, 'openaicompatible',
            )
            with self.assertRaisesRegex(ValueError, 'API Key'):
                self.config(apiType=protocol, apiKey=' ')

    def test_health_reports_protocols_from_the_selected_next_runtime(self):
        from flask import Flask
        from server import PDFTranslator
        from utils import execute

        command, env, model = self.next_launcher_fixture()
        settings = model.with_name('model.py')
        settings.write_text('class TranslationSettings:\n    rpm: int = 0\n')
        translator = PDFTranslator.__new__(PDFTranslator)
        translator._args = SimpleNamespace(enable_venv=True, enable_winexe=False)
        translator.env_manager = SimpleNamespace(
            get_existing_command_and_env=lambda _: (command, env),
        )
        app = Flask(__name__)
        app.add_url_rule('/health', view_func=translator.health_check)
        with app.test_client() as client, patch.object(subprocess, 'run', wraps=subprocess.run) as run:
            supported = client.get('/health')
            self.assertEqual(supported.status_code, 200)
            self.assertIs(supported.get_json().get('llmRpm'), True)
            self.assertEqual(supported.get_json()['llmApiProtocols'], [
                'openai-compatible', 'openai-responses', 'anthropic-messages',
            ])
            job_command = execute.prepare_table_runtime_command([
                *command, '--openaicompatible',
                '--openai-compatible-api-protocol', 'anthropic-messages',
            ])
            execute.prepare_llm_api_runtime(job_command, env.copy())
            self.assertEqual(run.call_count, 1)

            model.write_text('class OpenAICompatibleSettings:\n    pass\n', encoding='utf-8')
            settings.write_text('class TranslationSettings:\n    term_rpm: int = 0\n')
            stock = client.get('/health')
            self.assertEqual(stock.status_code, 200)
            self.assertIs(stock.get_json().get('llmRpm'), False)
            self.assertEqual(stock.get_json()['llmApiProtocols'], ['openai-compatible'])

    def test_health_does_not_start_conda_run_to_find_a_missing_runtime(self):
        from utils import environment_lifecycle
        from utils.execute import llm_api_protocols_for_runtime
        from utils.venv import VirtualEnvManager

        manager = VirtualEnvManager(None, None, 'conda', skip_install=True)
        options = SimpleNamespace(enable_venv=True, enable_winexe=False)
        with (
            patch.object(environment_lifecycle, 'find_conda_env_path', return_value=None),
            patch.object(environment_lifecycle, '_query_conda_python', return_value=None) as query,
        ):
            self.assertEqual(llm_api_protocols_for_runtime(options, manager), ['openai-compatible'])
        query.assert_not_called()

    def test_runtime_settings_are_accepted_by_real_next_engine(self):
        try:
            from pdf2zh_next.config.translate_engine_model import OpenAICompatibleSettings
        except ImportError:
            self.skipTest("pdf2zh-next integration runtime is not installed")
        path = self.source('pdf2zh_next')
        config = self.config(extra={'openai_compatible_enable_json_mode': False})
        with config.runtime_config_file(path) as runtime:
            settings = OpenAICompatibleSettings(**self.provider(runtime, 'pdf2zh_next'))
            settings.validate_settings()
            self.assertEqual(settings.openai_compatible_api_key, 'test-key')
            self.assertEqual(settings.openai_compatible_model, 'test-model')
            self.assertIs(settings.openai_compatible_enable_json_mode, False)
            self.assertIsNone(settings.openai_compatible_timeout)

    def test_null_credentials_are_cleared_and_invalid_field_types_fail_early(self):
        path = self.source('pdf2zh_next')
        with self.config(apiKey=None).runtime_config_file(path) as runtime:
            self.assertEqual(self.provider(runtime, 'pdf2zh_next')['openai_compatible_api_key'], '')
        with self.assertRaisesRegex(ValueError, 'apiKey'):
            self.config(apiKey=123)

    def test_imported_legacy_engine_uses_instance_options(self):
        import server

        options = SimpleNamespace(enable_venv=False, wenyi_data_dir=Path(self.directory, 'wenyi'))
        translator = server.PDFTranslator(options)
        source = self.source('pdf2zh')
        for babeldoc, lang_in, lang_out, names in (
            (False, 'zh-CN', 'en', ('paper-mono.pdf', 'paper-dual.pdf')),
            (True, 'en', 'zh-CN', ('paper.zh.mono.pdf', 'paper.zh.dual.pdf')),
        ):
            with self.subTest(babeldoc=babeldoc):
                config = self.config(engine='pdf2zh')
                config.babeldoc = babeldoc
                config.sourceLang, config.targetLang = lang_in, lang_out
                config.output_dir = self.directory
                config.skip_font_subsets = True
                paths = [Path(self.directory, name) for name in names]
                options.enable_venv = babeldoc
                translator.env_manager = object()

                def execute(command, task_id, args_seen, manager):
                    self.assertIs(args_seen, translator._args)
                    self.assertIs(manager, translator.env_manager if options.enable_venv else None)
                    self.assertEqual(task_id, 'job')
                    runtime = command[command.index('--config') + 1]
                    self.assertTrue(Path(runtime).is_file())
                    self.assertEqual(command, [
                        'pdf2zh', 'paper.pdf', '--t', '8', '--output', self.directory,
                        '--service', 'openailiked', '--lang-in', 'en' if babeldoc else 'zh',
                        '--lang-out', 'zh' if babeldoc else 'en', '--config', runtime,
                        '--skip-subset-fonts', *(['--babeldoc'] if babeldoc else []),
                    ])
                    for path in paths:
                        self.write_pdf(path)

                with patch.dict(server.config_path, pdf2zh=str(source)), \
                        patch.object(server, 'execute_with_progress', side_effect=execute) as runner:
                    result = translator.translate_pdf('paper.pdf', config, 'job')
                runner.assert_called_once()
                self.assertEqual(result, [str(path) for path in paths])
                self.assertEqual((config.sourceLang, config.targetLang), (lang_in, lang_out))
                if not babeldoc:
                    self.assertIs(config.dual_source_trans_first, False)

    def test_both_engines_write_a_side_by_side_pdf(self):
        import pymupdf
        import server
        from utils.translation_outputs import convert_dual_layout, native_dual_mode, write_side_by_side
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        cropper = server.Cropper()
        folder = Path(self.directory)
        alternating = folder / 'paper-dual.pdf'
        with pymupdf.open() as document:
            for label in ('ORIGINAL', 'TRANSLATED'):
                page = document.new_page(width=200, height=100)
                page.insert_text((20, 50), label, fontsize=12)
            document.save(alternating)
        legacy = SimpleNamespace(
            engine='pdf2zh', babeldoc=False, trans_first=False,
            dual_source_trans_first=False, dual_mode='LR',
        )
        stitched = Path(translator.get_filename_after_process(alternating, 'compare', legacy.engine))
        write_side_by_side(cropper, str(alternating), 'TB', str(stitched), legacy)
        with pymupdf.open(stitched) as document:
            self.assertEqual(len(document), 1)
            original = document[0].search_for('ORIGINAL')[0]
            translated = document[0].search_for('TRANSLATED')[0]
            self.assertLess(original.x0, translated.x0)

        side_by_side = folder / 'paper.zh.dual.pdf'
        with pymupdf.open() as document:
            page = document.new_page(width=400, height=100)
            page.insert_text((20, 50), 'SIDE', fontsize=12)
            document.save(side_by_side)
        babeldoc = SimpleNamespace(
            engine='pdf2zh', babeldoc=True, trans_first=False, dual_mode='TB',
        )
        self.assertEqual(native_dual_mode(babeldoc), 'LR')
        copied = Path(translator.get_filename_after_process(side_by_side, 'compare', babeldoc.engine))
        write_side_by_side(cropper, str(side_by_side), native_dual_mode(babeldoc), str(copied), babeldoc)
        self.assertEqual(copied.name, 'paper.zh.compare.pdf')
        self.assertEqual(copied.read_bytes(), side_by_side.read_bytes())

        newer = SimpleNamespace(engine='pdf2zh_next', babeldoc=False, dual_mode='LR')
        self.assertEqual(native_dual_mode(newer), 'LR')

        wide = folder / 'wide.LR_dual.pdf'
        with pymupdf.open() as document:
            page = document.new_page(width=400, height=100)
            page.insert_text((20, 50), 'LEFT', fontsize=12)
            page.insert_text((220, 50), 'RIGHT', fontsize=12)
            document.save(wide)
        split = Path(convert_dual_layout(cropper, str(wide), 'LR', 'TB', babeldoc))
        with pymupdf.open(split) as document:
            self.assertEqual(len(document), 2)
            self.assertEqual(len(document[0].search_for('LEFT')), 1)
            self.assertEqual(document[0].search_for('RIGHT'), [])
            self.assertEqual(len(document[1].search_for('RIGHT')), 1)
        stitched_back = Path(convert_dual_layout(cropper, str(alternating), 'TB', 'LR', legacy))
        with pymupdf.open(stitched_back) as document:
            self.assertEqual(len(document), 1)
            self.assertLess(
                document[0].search_for('ORIGINAL')[0].x0,
                document[0].search_for('TRANSLATED')[0].x0,
            )

    def test_publication_does_not_overwrite_a_different_jobs_download(self):
        import server
        output = Path(self.directory) / 'translated'
        output.mkdir()
        previous = output / 'paper.zh-CN.mono.pdf'
        previous.write_bytes(b'old')
        workspace = server._JobFiles(output, 'paper.pdf')
        produced = workspace.directory / 'paper.zh-CN.mono.pdf'
        produced.write_bytes(b'new')
        published = workspace.publish([produced])
        self.assertNotEqual(published, [str(previous.resolve())])
        self.assertEqual(previous.read_bytes(), b'old')
        self.assertEqual(Path(published[0]).read_bytes(), b'new')
        workspace.cleanup()

    def test_normal_translation_entry_uses_private_config_until_engine_returns(self):
        import server
        path = self.source('pdf2zh_next')
        config = self.config()
        config.dual = False
        config.output_dir = self.directory
        captured = []
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        translator.warmup = None
        def execute(command, task_id, options, manager, child_env, *, replace_api_config=False,
                    translation_report=None, requires_rpm=False):
            self.assertNotIn("--watermark-output-mode", command)
            self.assertEqual(child_env["PDF2ZH_WATERMARK_OUTPUT_MODE"], "no_watermark")
            runtime = command[command.index('--config-file') + 1]
            captured.append(runtime)
            self.assertTrue(Path(runtime).is_file())
            self.assertIn('--openaicompatible', command)
            self.write_pdf(Path(self.directory, 'paper.no_watermark.zh-CN.mono.pdf'))
        with patch.object(server, 'config_path', {'pdf2zh_next': str(path)}), \
                patch.object(server, 'output_folder', self.directory), \
                patch.object(translator, '_args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                patch.object(server, 'execute_with_progress', side_effect=execute):
            result = translator.translate_pdf_next('paper.pdf', config)
        self.assertTrue(result)
        self.assertEqual(len(captured), 1)
        self.assertFalse(Path(captured[0]).exists())

    def test_translation_passes_only_the_selected_protocol_to_next(self):
        import server

        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        translator.warmup = None
        source = self.source('pdf2zh_next')
        marker = '--openai-compatible-api-protocol'
        for protocol in ('openai-compatible', 'openai-responses', 'anthropic-messages'):
            with self.subTest(protocol=protocol), tempfile.TemporaryDirectory() as job:
                config = self.config(apiType=protocol, extra={
                    'openai_compatible_api_protocol': 'ignored',
                    'openai_compatible_base_url': 'https://different.test/v1',
                    'openai_compatible_model': 'different-model',
                    'openai_compatible_api_key': 'different-key',
                })
                config.dual = False
                config.output_dir = job

                def execute(command, task_id, options, manager, child_env, *, replace_api_config=False,
                            translation_report=None, requires_rpm=False):
                    self.assertIn('--openaicompatible', command)
                    if protocol == 'openai-compatible':
                        self.assertNotIn(marker, command)
                    else:
                        self.assertEqual(command[command.index(marker) + 1], protocol)
                    runtime = command[command.index('--config-file') + 1]
                    detail = self.provider(runtime, 'pdf2zh_next')
                    self.assertNotIn('openai_compatible_api_protocol', detail)
                    if protocol != 'openai-compatible':
                        self.assertEqual(detail['openai_compatible_base_url'], 'https://example.test/v1')
                        self.assertEqual(detail['openai_compatible_model'], 'test-model')
                        self.assertEqual(detail['openai_compatible_api_key'], 'test-key')
                        self.assertIs(detail['openai_compatible_send_reasoning_effort'], False)
                    self.write_pdf(Path(job, 'paper.no_watermark.zh-CN.mono.pdf'))

                with patch.object(server, 'config_path', {'pdf2zh_next': str(source)}), \
                        patch.object(translator, '_args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                        patch.object(server, 'execute_with_progress', side_effect=execute) as run:
                    self.assertTrue(translator.translate_pdf_next('paper.pdf', config))
                    run.assert_called_once()

    def test_next_launcher_checks_native_capability_and_scopes_environment(self):
        from utils import execute

        flag = '--openai-compatible-api-protocol'
        launcher = ['python-fixture', '-m', 'pdf2zh_next']
        command = [*launcher, '--openaicompatible', flag, 'openai-responses']
        options = SimpleNamespace(enable_venv=False)
        inherited = {
            'PDF2ZH_OPENAI_COMPATIBLE_API_PROTOCOL': 'anthropic-messages',
            'PDF2ZH_OPENAI-COMPATIBLE-API-PROTOCOL': 'anthropic-messages',
            'PDF2ZH_OPENAI_COMPATIBLE_API_KEY': 'inherited-key',
            'PDF2ZH_OPENAI_COMPATIBLE_BASE_URL': 'https://different.test/v1',
            'PDF2ZH_openai-compatible-base-url': 'https://different.test/v1',
            'PDF2ZH_OPENAI_COMPATIBLE_MODEL': 'inherited-model',
            'PDF2ZH_OPENAI_COMPATIBLE_TIMEOUT': '4',
            'PDF2ZH_OPENAI-COMPATIBLE-TEMPERATURE': '0.4',
            'PDF2ZH_OPENAI_COMPATIBLE_REASONING_EFFORT': 'low',
            'PDF2ZH_OPENAI_COMPATIBLE_SEND_REASONING_EFFORT': 'true',
            'PDF2ZH_OPENAI_COMPATIBLE_SEND_TEMPERATURE': 'true',
            'PDF2ZH_OPENAI_COMPATIBLE_ENABLE_JSON_MODE': 'true',
            'PDF2ZH_DEEPSEEK_MODEL': 'unrelated-model',
        }
        with patch.object(execute, '_execute_with_pipes' if sys.platform == 'win32' else '_execute_with_pty') as launch, \
                patch.object(execute, 'probe_native_api_runtime') as probe, \
                patch.dict(os.environ, inherited):
            probe.return_value = execute.NativeApiCapability.UNSUPPORTED
            with self.assertRaisesRegex(ValueError, 'pdf2zh_next.*API'):
                execute.execute_with_progress(command, None, options, None)
            launch.assert_not_called()
            self.assertEqual(Path(probe.call_args.args[0][2]).name, 'table_runner.py')

            probe.return_value = execute.NativeApiCapability.SUPPORTED
            execute.execute_with_progress(command, None, options, None)
            child_environment = launch.call_args.args[1]
            with self.subTest("native API"):
                self.assertEqual(
                    {name.replace('-', '_').upper() for name in child_environment
                     if name.replace('-', '_').upper().startswith('PDF2ZH_OPENAI_COMPATIBLE_')},
                    {'PDF2ZH_OPENAI_COMPATIBLE_API_PROTOCOL'},
                )
                self.assertEqual(child_environment['PDF2ZH_DEEPSEEK_MODEL'], 'unrelated-model')

            probe.reset_mock()
            execute.execute_with_progress([*launcher, '--openaicompatible'], None, options, None)
            child_environment = launch.call_args.args[1]
            self.assertEqual(child_environment['PDF2ZH_OPENAI_COMPATIBLE_API_PROTOCOL'], 'openai-compatible')
            self.assertNotIn('PDF2ZH_OPENAI-COMPATIBLE-API-PROTOCOL', child_environment)
            self.assertEqual(child_environment['PDF2ZH_OPENAI_COMPATIBLE_API_KEY'], 'inherited-key')
            self.assertEqual(child_environment['PDF2ZH_OPENAI_COMPATIBLE_TIMEOUT'], '4')
            probe.assert_not_called()

    def test_replace_chat_adapter_scope_preserves_unrelated_environment(self):
        from utils.execute import prepare_llm_api_runtime

        env = {
            'PDF2ZH_OPENAI_COMPATIBLE_API_KEY': 'inherited-key',
            'PDF2ZH_openai-compatible-timeout': '17',
            'PDF2ZH_OPENAI_COMPATIBLE_SEND_TEMPERATURE': 'true',
            'PDF2ZH_DEEPSEEK_API_KEY': 'other-provider-key',
        }
        prepare_llm_api_runtime(
            ['pdf2zh_next', '--openaicompatible'], env, replace_api_config=True,
        )
        self.assertEqual(env, {
            'PDF2ZH_OPENAI_COMPATIBLE_API_PROTOCOL': 'openai-compatible',
            'PDF2ZH_DEEPSEEK_API_KEY': 'other-provider-key',
        })

    def test_delegated_replace_chat_scopes_environment_in_the_engine_process(self):
        from utils import execute

        key = 'PDF2ZH_OPENAI_COMPATIBLE_API_KEY'
        with (
            patch.dict(os.environ, {'ZOTERO_PDF2ZH_DELEGATED_NEXT': '1', key: 'adapter-default'}),
            patch.object(execute, '_execute_with_pipes' if sys.platform == 'win32' else '_execute_with_pty') as launch,
            patch.object(os, 'execvp') as run_engine,
        ):
            execute.execute_with_progress(
                ['pdf2zh_next', '--openaicompatible'], None,
                SimpleNamespace(enable_venv=False), None, replace_api_config=True,
            )
            docker_command, docker_env = launch.call_args.args[:2]
            self.assertEqual(docker_env[key], 'adapter-default')

            with patch.object(sys, 'argv', ['utils.execute', *docker_command[1:]]):
                execute.run_delegated_next()
            self.assertNotIn(key, os.environ)
            engine_args = run_engine.call_args.args[1]
            self.assertIn('--openaicompatible', engine_args)
            self.assertFalse(any(arg.startswith('--zotero-') for arg in engine_args))

    def test_report_requires_paired_next_and_babeldoc_and_tracks_both_sources(self):
        from utils.environment_lifecycle import supports_translation_report
        launcher, env, model = self.next_launcher_fixture()
        basic = model.with_name("model.py")
        babeldoc = Path(self.directory, "babeldoc")
        config = babeldoc / "format" / "pdf" / "translation_config.py"
        config.parent.mkdir(parents=True)
        (babeldoc / "__init__.py").touch()
        config.write_text("class TranslationConfig:\n    def __init__(self): pass\n")
        self.assertFalse(supports_translation_report(launcher, env))
        basic.write_text("class BasicSettings:\n    translation_report: str | None = None\n")
        self.assertFalse(supports_translation_report(launcher, env))
        config.write_text("class TranslationConfig:\n    def __init__(self, *, body_cache=None): pass\n")
        self.assertTrue(supports_translation_report(launcher, env))
        self.assertFalse((model.parents[1] / 'full-engine-was-started').exists())

    def test_pool_probe_checks_constructor_and_rechecks_when_engine_changes(self):
        from utils.environment_lifecycle import supports_account_pool
        launcher, env, model = self.next_launcher_fixture()
        model.with_name('model.py').write_text('class BasicSettings:\n    translation_report: str | None = None\n')
        model.with_name('main.py').write_text('flag = "--pool-task-id"')
        (model.parents[1] / 'pool_runtime.py').touch()
        babel = Path(self.directory, 'babeldoc')
        config = babel / 'format/pdf/translation_config.py'
        config.parent.mkdir(parents=True)
        (babel / '__init__.py').touch()
        (babel / 'rust_layout_service.py').write_text('supports_layout_permit = True')
        (babel / 'rust_translation_service.py').write_text('marks_body_batches = True')
        for args, supported in [('body_cache', False), ('body_cache, working_dir', False),
                                ('body_cache, working_dir, doc_layout_model', True)]:
            config.write_text(f'class TranslationConfig:\n    def __init__(self, *, {args}): pass\n')
            self.assertEqual(supports_account_pool(launcher, env), supported, args)
        model.with_name('main.py').write_text('flag = None')
        self.assertFalse(supports_account_pool(launcher, env))

    def test_next_uses_job_settings_over_environment_and_saved_values(self):
        from utils import execute
        import server
        try:
            from pdf2zh_next.config.main import ConfigManager
        except ImportError:
            self.skipTest("pdf2zh-next integration runtime is not installed")
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        translator.warmup = None
        translator._args = SimpleNamespace(enable_winexe=False, enable_venv=False)
        source = Path(self.directory, "settings.toml")
        paper = Path(self.directory, "paper.pdf")
        self.write_pdf(paper)
        manager = ConfigManager()
        for pool, enabled in ((0, True), (1, False), (42, True)):
            other = not enabled
            old = {"translation": {"pool_max_workers": 987, "qps": 99,
                                    "save_auto_extracted_glossary": other, "no_auto_extract_glossary": other},
                   "pdf": {"translate_table_text": other, "no_mono": True, "no_dual": False,
                           "dual_translate_first": True, "use_alternating_pages_dual": True}}
            source.write_text(toml.dumps(old), encoding="utf-8")
            env = {"PDF2ZH_" + key.upper(): str(value) for group in old.values() for key, value in group.items()}
            env["PDF2ZH-POOL-MAX-WORKERS"] = "985"
            env["PDF2ZH_TRANSLATION_REPORT"] = "unrelated.json"
            config = Config({"engine": "pdf2zh_next", "next_service": "bing", "mono": True, "dual": False,
                             "qps": "10", "poolSize": pool, "saveGlossary": enabled, "disableGlossary": enabled,
                             "translateTableText": enabled})
            config.output_dir = self.directory

            def run(command, child_env, *args):
                for option in ("--translate-table-text", "--save-auto-extracted-glossary",
                               "--no-auto-extract-glossary", "--pool-max-worker", "--pool-max-workers"):
                    self.assertNotIn(option, command)
                self.assertEqual(command.count("--qps"), 1)
                with patch.object(sys, "argv", ["pdf2zh_next", *command[4:]]), \
                        patch.dict(os.environ, child_env, clear=True), \
                        patch.object(manager, "_default_config_file_path", source), \
                        patch.object(manager, "_update_version_default_config"):
                    effective = manager.initialize_config()
                self.assertIsNone(effective.basic.translation_report)
                self.assertEqual(effective.translation.qps, 10)
                self.assertEqual(effective.translation.pool_max_workers, pool or None)
                self.assertIs(effective.translation.save_auto_extracted_glossary, enabled)
                self.assertIs(effective.translation.no_auto_extract_glossary, enabled)
                self.assertIs(effective.pdf.translate_table_text, enabled)
                self.assertFalse(effective.pdf.no_mono or effective.pdf.use_alternating_pages_dual)
                self.assertTrue(effective.pdf.no_dual)
                self.write_pdf(Path(self.directory, "paper.zh-CN.mono.pdf"))

            with self.subTest(pool=pool), patch.dict(os.environ, env), \
                    patch.dict(server.config_path, pdf2zh_next=str(source)), \
                    patch.object(execute, "supports_translation_report", return_value=False), \
                    patch.object(execute, "_execute_with_pipes", side_effect=run), \
                    patch.object(execute, "_execute_with_pty", side_effect=run):
                translator.translate_pdf_next(str(paper), config)
                self.assertEqual(os.environ["PDF2ZH_POOL_MAX_WORKERS"], "987")
                self.assertEqual(config.pool_size, pool)
                self.assertEqual(toml.load(source), old)

    def test_native_probe_reuses_parser_capability_until_engine_source_changes(self):
        from utils import execute

        launcher, env, model = self.next_launcher_fixture()
        command = [
            *launcher, '--openaicompatible',
            '--openai-compatible-api-protocol', 'openai-responses',
        ]
        with patch.object(subprocess, 'run', wraps=subprocess.run) as run:
            with ThreadPoolExecutor(max_workers=2) as twice:
                list(twice.map(lambda _: execute.prepare_llm_api_runtime(command, env.copy()), range(2)))
            self.assertEqual(run.call_count, 1)
            self.assertFalse((model.parents[1] / 'full-engine-was-started').exists())

        model.write_text('class OpenAICompatibleSettings:\n    pass\n', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '不支持所选 API 协议'):
            execute.prepare_llm_api_runtime(command, env.copy())

    def test_unrelated_launcher_help_is_reported_as_probe_failure(self):
        from utils import execute

        with self.assertRaisesRegex(ValueError, '无法验证.*API 协议'):
            execute.prepare_llm_api_runtime(
                [sys.executable, '--openaicompatible',
                 '--openai-compatible-api-protocol', 'anthropic-messages'],
                os.environ.copy(),
            )

    def test_native_job_and_health_use_the_python_selected_by_the_policy_runner(self):
        from utils import execute

        _, env, _ = self.next_launcher_fixture()
        env['PATH'] = self.directory
        env['ZOTERO_PDF2ZH_DELEGATED_NEXT'] = '0'
        command = [
            'pdf2zh_next', '--openaicompatible',
            '--openai-compatible-api-protocol', 'openai-responses',
        ]
        options = SimpleNamespace(enable_venv=False)
        with (
            patch.dict(os.environ, env),
            patch.object(execute, '_execute_with_pipes' if sys.platform == 'win32' else '_execute_with_pty') as launch,
        ):
            self.assertEqual(execute.llm_api_protocols_for_runtime(options), [
                'openai-compatible', 'openai-responses', 'anthropic-messages',
            ])
            execute.execute_with_progress(command, None, options, None)
        self.assertEqual(Path(launch.call_args.args[0][0]), Path(sys.executable))

    def test_watermark_preference_can_be_ignored_without_losing_job_outputs(self):
        import server
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        translator.warmup = None
        source = self.source('pdf2zh_next')
        with source.open('a') as stream:
            stream.write('\n[pdf]\nwatermark_output_mode = "both"\n')
        original = source.read_bytes()
        for selected in (False, True):
            with self.subTest(selected=selected), tempfile.TemporaryDirectory() as job:
                config = self.config()
                config.output_dir = job
                config.no_watermark = selected
                marker = '' if selected else '.no_watermark'
                names = [f'paper{marker}.zh-CN.{kind}.pdf' for kind in ('mono', 'dual')]
                def execute(command, task_id, options, manager, child_env, *, replace_api_config=False,
                            translation_report=None, requires_rpm=False):
                    self.assertEqual(child_env, {'PDF2ZH_WATERMARK_OUTPUT_MODE':
                                     'no_watermark' if selected else 'watermarked'})
                    self.assertNotIn('--watermark-output-mode', command)
                    runtime = toml.load(command[command.index('--config-file') + 1])
                    self.assertNotIn('watermark_output_mode', runtime['pdf'])
                    for name in names:
                        self.write_pdf(Path(job, name))
                with patch.object(server, 'config_path', {'pdf2zh_next': str(source)}), \
                        patch.object(translator, '_args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                        patch.object(server, 'execute_with_progress', side_effect=execute) as run:
                    result = translator.translate_pdf_next('paper.pdf', config)
                self.assertEqual([result.mono, result.dual], [str(Path(job, name)) for name in names])
                run.assert_called_once()
                self.assertEqual(source.read_bytes(), original)
