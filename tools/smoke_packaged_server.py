"""Exercise the extracted Flask app with a stub at the engine boundary."""
import base64
import io
import os
from pathlib import Path
import sys
from types import SimpleNamespace
from urllib.parse import quote


def forbid_network(event, _args):
    if event in {'socket.connect', 'socket.getaddrinfo'}:
        raise RuntimeError('The release smoke test runs offline')


def smoke(root, expected_version):
    sys.addaudithook(forbid_network)
    sys.path.insert(0, str(root))
    import server
    from pypdf import PdfWriter

    # Let the real capability probe inspect a disposable package instead of
    # finding a different Next installation in the developer's environment.
    os.environ['PATH'] = str(root / 'no-external-launchers')
    os.environ['PYTHONPATH'] = str(root)
    os.environ.pop('ZOTERO_PDF2ZH_DELEGATED_NEXT', None)
    fixture = root / 'pdf2zh_next'
    (fixture / 'config').mkdir(parents=True)
    (fixture / '__init__.py').write_text('', encoding='utf-8')
    (fixture / '__main__.py').write_text('raise RuntimeError("Engine launched")\n', encoding='utf-8')
    (fixture / 'config/main.py').write_text(
        'def flag(field_name):\n    return field_name.replace("_", "-").lower()\n',
        encoding='utf-8',
    )
    settings = fixture / 'config/translate_engine_model.py'
    settings.write_text('class OpenAICompatibleSettings:\n    pass\n', encoding='utf-8')
    server.prepare_path()
    options = SimpleNamespace(
        enable_venv=False, wenyi_data_dir=root / 'wenyi-data',
        wenyi_cache_dir=root / 'wenyi-cache',
    )
    translator = server.PDFTranslator(options)
    buffer = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=160, height=120)
    writer.write(buffer)
    pdf = buffer.getvalue()

    def translate_offline(task_id, input_path, config, plan):
        if config.engine != 'pdf2zh_next' or plan.products != ('mono',) or Path(input_path).read_bytes() != pdf:
            raise RuntimeError('Unexpected input passed to the release smoke engine')
        result = Path(config.output_dir) / 'release-smoke.zh.mono.pdf'
        result.write_bytes(pdf)
        return translator._complete_job_files(task_id, [result], 'done', config)

    translator._execute_translate_job = translate_offline
    try:
        with translator.app.test_client() as client:
            with client.get('/health') as health:
                body = health.get_json()
                if (health.status_code != 200 or body['version'] != expected_version
                        or body['llmApiProtocols'] != ['openai-compatible']):
                    raise RuntimeError('Packaged /health did not report its stock capabilities')
            settings.write_text(
                'class OpenAICompatibleSettings:\n    openai_compatible_api_protocol: str | None = None\n',
                encoding='utf-8',
            )
            with client.get('/health') as health:
                protocols = health.get_json()['llmApiProtocols']
                if health.status_code != 200 or set(protocols) != {
                    'openai-compatible', 'openai-responses', 'anthropic-messages',
                }:
                    raise RuntimeError('Packaged /health did not report the selected runtime protocols')
            with client.post('/translate', json={
                'engine': 'pdf2zh_next', 'next_service': 'bing',
                'fileName': 'release-smoke.pdf', 'mono': True, 'dual': False,
                'fileContent': base64.b64encode(pdf).decode('ascii'),
            }) as submitted:
                body = submitted.get_json()
                if submitted.status_code != 200 or body.get('status') != 'success':
                    raise RuntimeError(f'Packaged /translate returned HTTP {submitted.status_code}')
                artifacts = body['fileList']
                if len(artifacts) != 1:
                    raise RuntimeError(f'Expected one translated PDF, received {len(artifacts)}')
            with client.get('/translatedFile/' + quote(artifacts[0], safe='')) as downloaded:
                if downloaded.status_code != 200 or downloaded.data != pdf:
                    raise RuntimeError('The packaged Server could not return the translated PDF')
    finally:
        translator.wenyi.close()
    print('Packaged Server passed offline health, submission, and download')


if __name__ == '__main__':
    smoke(Path(sys.argv[1]), sys.argv[2])
