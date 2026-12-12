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
        source = self.source('pdf2zh_next')
        with source.open('a') as stream:
            stream.write('\n[translation]\ntypography = \'{"body":{"scale":0.85}}\'\n')
        for supplied in (False, True):
            config = Config({"engine": "pdf2zh_next", **({"typography": "{}"} if supplied else {})})
            config.no_dual = True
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
                    patch.object(server, 'args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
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
            stock = client.get('/health')
            self.assertEqual(stock.status_code, 200)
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

    def test_normal_translation_entry_uses_private_config_until_engine_returns(self):
        import server
        path = self.source('pdf2zh_next')
        config = self.config()
        config.no_dual = True
        captured = []
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
        def execute(command, task_id, options, manager, child_env, *, replace_api_config=False):
            self.assertNotIn("--watermark-output-mode", command)
            self.assertEqual(child_env["PDF2ZH_WATERMARK_OUTPUT_MODE"], "no_watermark")
            runtime = command[command.index('--config-file') + 1]
            captured.append(runtime)
            self.assertTrue(Path(runtime).is_file())
            self.assertIn('--openaicompatible', command)
            self.write_pdf(Path(self.directory, 'paper.no_watermark.zh-CN.mono.pdf'))
        with patch.object(server, 'config_path', {'pdf2zh_next': str(path)}), \
                patch.object(server, 'output_folder', self.directory), \
                patch.object(server, 'args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                patch.object(server, 'execute_with_progress', side_effect=execute):
            result = translator.translate_pdf_next('paper.pdf', config)
        self.assertTrue(result)
        self.assertEqual(len(captured), 1)
        self.assertFalse(Path(captured[0]).exists())

    def test_translation_passes_only_the_selected_protocol_to_next(self):
        import server

        translator = server.PDFTranslator.__new__(server.PDFTranslator)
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
                config.no_dual = True
                config.output_dir = job

                def execute(command, task_id, options, manager, child_env, *, replace_api_config=False):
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
                        patch.object(server, 'args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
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
        with patch.object(execute.sys, 'platform', 'win32'), \
                patch.object(execute, '_execute_with_pipes') as launch, \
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
            patch.object(execute.sys, 'platform', 'win32'),
            patch.object(execute, '_execute_with_pipes') as launch,
            patch.object(os, 'execvp') as run_engine,
        ):
            execute.execute_with_progress(
                ['pdf2zh_next', '--openaicompatible'], None,
                SimpleNamespace(enable_venv=False), None, replace_api_config=True,
            )
            docker_command, docker_env, _ = launch.call_args.args
            self.assertEqual(docker_env[key], 'adapter-default')

            with patch.object(sys, 'argv', ['utils.execute', *docker_command[1:]]):
                execute.run_delegated_next()
            self.assertNotIn(key, os.environ)
            engine_args = run_engine.call_args.args[1]
            self.assertIn('--openaicompatible', engine_args)
            self.assertFalse(any(arg.startswith('--zotero-') for arg in engine_args))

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
            patch.object(execute.sys, 'platform', 'win32'),
            patch.object(execute, '_execute_with_pipes') as launch,
        ):
            self.assertEqual(execute.llm_api_protocols_for_runtime(options), [
                'openai-compatible', 'openai-responses', 'anthropic-messages',
            ])
            execute.execute_with_progress(command, None, options, None)
        self.assertEqual(Path(launch.call_args.args[0][0]), Path(sys.executable))

    def test_watermark_preference_can_be_ignored_without_losing_job_outputs(self):
        import server
        translator = server.PDFTranslator.__new__(server.PDFTranslator)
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
                def execute(command, task_id, options, manager, child_env, *, replace_api_config=False):
                    self.assertEqual(child_env, {'PDF2ZH_WATERMARK_OUTPUT_MODE':
                                     'no_watermark' if selected else 'watermarked'})
                    self.assertNotIn('--watermark-output-mode', command)
                    runtime = toml.load(command[command.index('--config-file') + 1])
                    self.assertNotIn('watermark_output_mode', runtime['pdf'])
                    for name in names:
                        self.write_pdf(Path(job, name))
                with patch.object(server, 'config_path', {'pdf2zh_next': str(source)}), \
                        patch.object(server, 'args', SimpleNamespace(enable_winexe=False, enable_venv=False), create=True), \
                        patch.object(server, 'execute_with_progress', side_effect=execute) as run:
                    result = translator.translate_pdf_next('paper.pdf', config)
                self.assertEqual(result, [str(Path(job, name)) for name in names])
                run.assert_called_once()
                self.assertEqual(source.read_bytes(), original)
