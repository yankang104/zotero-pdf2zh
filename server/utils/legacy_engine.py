"""Run pdf2zh 1.x without depending on the Server's CLI entry point."""

import os
from dataclasses import dataclass

from pypdf import PdfReader

from utils.pdf2zh_font_retry import execute_legacy_pdf_with_font_fallback


@dataclass(frozen=True)
class LegacyResult:
    mono: str
    dual: str
    trans_first: bool | None


def _language(code):
    return 'zh' if code == 'zh-CN' else str(code)


def run_legacy(input_path, config, task_id, *, args, manager, job_output, runtime_config, runner) -> LegacyResult:
    target = _language(config.targetLang)
    command = [
        'pdf2zh', input_path,
        '--t', str(config.thread_num),
        '--output', str(job_output),
        '--service', str(config.engine_service),
        '--lang-in', _language(config.sourceLang),
        '--lang-out', target,
        '--config', runtime_config,
    ]
    if config.skip_last_pages and config.skip_last_pages > 0:
        end = len(PdfReader(input_path).pages) - config.skip_last_pages
        if end < 1:
            raise ValueError('跳过尾页后没有可翻译的页面，请减小 skip_last_pages。')
        command.extend(['-p', f'1-{end}'])
    if config.skip_font_subsets:
        command.append('--skip-subset-fonts')
    if config.babeldoc:
        print('🔍 [Zotero PDF2zh Server] 目前不推荐使用pdf2zh 1.x + babeldoc, 如有需要，请直接使用pdf2zh_next')
        command.append('--babeldoc')

    execute_legacy_pdf_with_font_fallback(command, runner, task_id, args, manager)
    stem = os.path.splitext(os.path.basename(input_path))[0]
    prefix = os.path.join(job_output, f'{stem}.{target}.' if config.babeldoc else f'{stem}-')
    # The native 1.x output alternates original then translation. Its BabelDOC
    # output is side by side, so there is no alternating page order to declare.
    return LegacyResult(prefix + 'mono.pdf', prefix + 'dual.pdf', None if config.babeldoc else False)
