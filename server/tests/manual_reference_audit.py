"""Run BabelDOC's real PDF pipeline with local marker translations, no LLM API.

Requires the validated engine and already-downloaded BabelDOC assets. All cache
writes use a temporary profile. Supply your own PDF; generated text is NOT a
real translation. The resulting report records translation and glossary inputs.
"""
import argparse
import ast
import json
import os
import re
from pathlib import Path
import shutil
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


# BabelDOC starts font-subsetting workers with spawn. They must use the same
# isolated cache before importing the writer/translator modules.
if __name__ == '__mp_main__' and os.environ.get('PDF2ZH_REFERENCE_AUDIT_PROFILE'):
    child_profile = Path(os.environ['PDF2ZH_REFERENCE_AUDIT_PROFILE'])
    child_expand = Path.expanduser
    patch.object(Path, 'home', return_value=child_profile).start()
    patch.object(Path, 'expanduser', lambda p: child_profile / str(p)[2:]
                 if str(p).startswith('~/') else child_expand(p)).start()


def compact(value):
    return re.sub(r'\s+', '', value).replace('−', '-')


def reference_translation(match):
    parts = re.split(r'(<[^<>]+>|\{v\d+\})', match[2])
    for index in range(0, len(parts), 2):
        parts[index] = re.sub(
            r'[A-Za-z][A-Za-z -]*',
            lambda phrase: '译题' * max(1, (len(phrase[0].strip()) + 4) // 5),
            parts[index],
        )
    return match[1] + ''.join(parts) + match[3]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    parser.add_argument('--assets-cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--native', action='store_true', help='Control run with native layout predictions')
    parser.add_argument('--expect-formula', action='append', default=[], help='Require this expression in one placeholder')
    parser.add_argument('--expect-entries', type=int, help='Require one translation input per bibliography entry')
    parser.add_argument('--expect-fragments', type=int, help='Require this many physical bibliography regions')
    parser.add_argument('--expect-text', action='append', default=[], help='Check a preserved string in the final PDF')
    parser.add_argument('--capture-stages', action='store_true', help='Keep native stage captures under the output folder')
    parser.add_argument('--no-terms', action='store_true')
    args = parser.parse_args()
    source = args.pdf.resolve()
    output = args.output.resolve()
    if output == source.parent:
        parser.error('Choose a separate output directory')
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='reference-audit-') as tmp:
        profile = Path(tmp)
        cache = profile / '.cache/babeldoc'
        cache.mkdir(parents=True)
        for name in ('fonts', 'cmap', 'models', 'tiktoken'):
            shutil.copytree(args.assets_cache / name, cache / name)
        expand = Path.expanduser
        with patch.dict(os.environ, {'PDF2ZH_REFERENCE_AUDIT_PROFILE': str(profile)}), \
                patch.object(Path, 'home', return_value=profile), patch.object(
            Path, 'expanduser', lambda p: profile / str(p)[2:]
            if str(p).startswith('~/') else expand(p)
        ):
            from babeldoc.docvision.doclayout import OnnxModel
            from babeldoc.translator.cache import db
            from babeldoc.translator.translator import BaseTranslator, set_translate_rate_limiter
            from babeldoc.format.pdf.translation_config import TranslationConfig
            from babeldoc.format.pdf.high_level import translate
            from utils.reference_layout import ReferenceLayoutModel
            from babeldoc import _rust_il
            from importlib.metadata import version
            if not args.native and not getattr(_rust_il, 'REFERENCE_ENTRY_LAYOUT', False):
                parser.error('Reference audit requires the rebuilt BabelDOC extension')

            class MarkerTranslator(BaseTranslator):
                name = 'reference-audit'

                def __init__(self):
                    super().__init__('en', 'zh', True)
                    self.inputs, self.terms = [], []
                    self.formulas = []

                def do_translate(self, text, rate_limit_params=None):
                    self.inputs.append(text)
                    if text.startswith('<ref-part-0>'):
                        return re.sub(r'(<ref-part-\d+>)(.*?)(</ref-part-\d+>)', reference_translation, text, flags=re.S)
                    return '译文 ' + text

                def do_llm_translate(self, text, rate_limit_params=None):
                    if text is None:
                        return None
                    if '## Here is the input:' in text:
                        items = json.loads(text.split('## Here is the input:')[-1])
                        for item in items:
                            if hint := item.get('formula_placeholders_hint'):
                                self.formulas.extend(ast.literal_eval(hint).values())
                        return json.dumps([{'id': item['id'], 'output': self.do_translate(item['input'])}
                                           for item in items], ensure_ascii=False)
                    if 'Now translate the following text:' in text:
                        return self.do_translate(text.split('Now translate the following text:')[-1].strip())
                    if 'expert multilingual terminologist' not in text:
                        raise ValueError('Unrecognized audit prompt; update the audit translator')
                    self.terms.append(text)
                    return '[]'

            # CPU avoids platform-specific CoreML compilation in this audit.
            with patch('babeldoc.docvision.doclayout.onnxruntime.get_available_providers',
                       return_value=['CPUExecutionProvider']):
                model = OnnxModel.from_pretrained()
            if not args.native:
                model = ReferenceLayoutModel(model)
            translator = MarkerTranslator()
            set_translate_rate_limiter(10000)
            config = TranslationConfig(
                translator, source, 'en', 'zh', model, output_dir=output,
                working_dir=(output if args.capture_stages else profile) / 'work',
                capture_stages=args.capture_stages, qps=10000, pool_max_workers=4,
                term_pool_max_workers=4, use_rich_pbar=False, skip_scanned_detection=True,
                auto_extract_glossary=not args.no_terms, disable_same_text_fallback=True,
                add_formula_placehold_hint=bool(args.expect_formula),
                translate_references=not args.native,
            )
            try:
                result = translate(config)
            finally:
                if not db.is_closed():
                    db.close()
            entry_inputs = [value for value in translator.inputs if value.startswith('<ref-part-0>')]
            report = {'source': str(source), 'marker_translation_only': True,
                      'pdf2zh_next': version('pdf2zh-next'), 'BabelDOC': version('BabelDOC'),
                      'reference_layout': not args.native, 'auto_extract_glossary': not args.no_terms,
                      'entry_count': getattr(model, 'entry_count', 0),
                      'fragment_count': getattr(model, 'fragment_count', 0),
                      'entry_inputs': entry_inputs,
                      'translation_inputs': translator.inputs, 'term_inputs': translator.terms,
                      'formula_hints': translator.formulas}
            (output / 'audit.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
            for expected in args.expect_formula:
                assert any(compact(expected) in compact(hint) for hint in translator.formulas), (
                    f'Formula {expected!r} did not reach the translator as one placeholder'
                )
            if args.expect_entries is not None or args.expect_text:
                import pymupdf

                with pymupdf.open(result.mono_pdf_path) as pdf:
                    rendered = ''.join(compact(page.get_text()) for page in pdf)
                for expected in args.expect_text:
                    assert compact(expected) in rendered, f'Missing preserved text in output PDF: {expected!r}'
            if args.expect_entries is not None:
                assert report['entry_count'] == args.expect_entries, report['entry_count']
                assert len(entry_inputs) == args.expect_entries, len(entry_inputs)
                assert rendered.count('译题') >= args.expect_entries, 'Bibliography translations missing in output PDF'
            if args.expect_fragments is not None:
                assert report['fragment_count'] == args.expect_fragments, report['fragment_count']
            print(result)
            print(f'Audit report: {output / "audit.json"}')


if __name__ == '__main__':
    main()
