"""Launch one Next job and read only its declared outputs."""

import json
import os
from dataclasses import dataclass
from pathlib import Path
import subprocess
import sys

from pypdf import PdfReader

from utils.config import NATIVE_API_PROTOCOLS
from utils.deepseek_thinking import FLASH_PATCH_FLAG, is_deepseek_flash_model
from utils.error_catalog import error_info
from utils.failover import watch_failover
from utils.execute import (
    NATIVE_API_PROTOCOL_FLAG, clean_job_environment, prepare_llm_api_runtime, scope_next_environment,
)
from utils.glossary_upload import temporary_glossary
from utils.table_mode import validate_table_runtime


@dataclass(frozen=True)
class NextResult:
    mono: str | None
    dual: str | None
    quality: dict | None


class TranslationReportError(RuntimeError):
    """A contracted Next report is missing or malformed."""


class TranslationQualityError(RuntimeError):
    def __init__(self, code, quality):
        self.info = error_info(code)
        self.quality = quality
        super().__init__(self.info["userMessage"])


def read_quality(path):
    try:
        quality = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise TranslationReportError(f"无法读取翻译引擎约定的 {path.name}。") from exc

    if not isinstance(quality, dict) or quality.keys() != {"outcome", "translated", "unresolved", "pages"}:
        raise TranslationReportError(f"{path.name} 字段不符合翻译报告协议。")
    done, remaining, pages = quality["translated"], quality["unresolved"], quality["pages"]
    if (type(done) is not int or done < 0 or type(remaining) is not int or remaining < 0
            or not isinstance(pages, list) or any(type(p) is not int or p < 1 for p in pages)
            or sorted(set(pages)) != pages or bool(pages) != bool(remaining) or len(pages) > remaining):
        raise TranslationReportError(f"{path.name} 的段落计数或页码无效。")
    has_translation = done > 0 or quality["outcome"] == "partial"
    expected = {
        (True, False): "complete", (True, True): "partial",
        (False, True): "untranslated", (False, False): "no_content",
    }[has_translation, remaining > 0]
    if quality["outcome"] != expected:
        raise TranslationReportError(f"{path.name} 的翻译状态与段落计数不符。")
    if expected == "untranslated":
        raise TranslationQualityError("NO_TRANSLATED_TEXT", quality)
    if expected == "no_content":
        raise TranslationQualityError("NO_TRANSLATABLE_CONTENT", quality)
    return quality


def _run_standalone(cmd, args, watermark_env, replace_api_config):
    cmd = [args.winexe_path, *cmd[1:]]
    cmd = [os.path.normpath(arg) if os.path.isfile(arg) or os.path.isdir(arg) else arg for arg in cmd]
    cwd = os.path.dirname(args.winexe_path)
    env = clean_job_environment(os.environ, watermark_env)
    scope_next_environment(env)
    prepare_llm_api_runtime(cmd, env, cwd=cwd, replace_api_config=replace_api_config)
    if args.winexe_attach_console:
        with subprocess.Popen(cmd, cwd=cwd, env=env, stderr=subprocess.PIPE, text=True, bufsize=1) as process:
            lines = []
            for line in process.stderr:
                lines.append(line)
                sys.stderr.write(line)
                sys.stderr.flush()
            if process.wait():
                raise subprocess.CalledProcessError(process.returncode, cmd, stderr="".join(lines))
    else:
        subprocess.run(cmd, cwd=cwd, env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                       capture_output=True, encoding="utf-8", check=True)


def run_next(input_path, config, plan, task_id, *, args, manager, job_output, config_file, report, runner):
    winexe = args.enable_winexe and os.path.exists(args.winexe_path)
    if winexe and config.requires_rpm:
        raise ValueError('RPM 限流需要配套的 Next Python 引擎。')
    validate_table_runtime(config.table_mode, engine="pdf2zh_next", winexe=winexe)
    with config.runtime_config_file(config_file) as runtime_config, temporary_glossary(
        getattr(config, "glossary_csv", None)
    ) as glossary_path, watch_failover(task_id, getattr(config, 'failover_names', ()), runtime_config):
        cmd, watermark_env = _command(
            input_path, config, plan, job_output, runtime_config, glossary_path, winexe
        )
        if getattr(config, 'pool_plan', None):
            if winexe:
                raise ValueError('账号池需要配套的本地 Next Python 引擎。')
            cmd.extend(['--pool-task-id', task_id])
        if getattr(config, 'layout_lock', None):
            watermark_env.update(ZOTERO_PDF2ZH_LAYOUT_LOCK=config.layout_lock,
                                 ZOTERO_PDF2ZH_LAYOUT_SLOTS=str(config.layout_concurrency))
        if not winexe and getattr(config, 'layout_state_dir', None):
            watermark_env['ZOTERO_PDF2ZH_LAYOUT_STATE'] = config.layout_state_dir
            if getattr(config, 'layout_cache_key', None):
                watermark_env['ZOTERO_PDF2ZH_LAYOUT_CACHE'] = config.layout_cache_key
        report_path = Path(job_output) / "translation-report.json" if report else None
        quality = None
        if winexe:
            _run_standalone(cmd, args, watermark_env, config.replace_api_config)
        elif runner(
            cmd, task_id, args, manager, watermark_env,
            replace_api_config=config.replace_api_config, translation_report=report_path,
            requires_rpm=config.requires_rpm,
        ):
            quality = read_quality(report_path)

    def output(kind):
        # Both watermark name conventions exist in supported Next releases.
        markers = (".no_watermark", "") if config.no_watermark else ("", ".no_watermark")
        names = [Path(job_output) / f"{Path(input_path).stem}{m}.{config.targetLang}.{kind}.pdf" for m in markers]
        return str(next((path for path in names if path.is_file()), names[0]))

    return NextResult(output("mono") if plan.need_mono else None,
                      output("dual") if plan.need_dual else None, quality)


def _command(input_path, config, plan, job_output, runtime_config, glossary_path, winexe):
    cmd = [
        "pdf2zh_next",
        input_path,
        '--' + config.engine_service,
        '--qps', str(config.qps),
        '--output', str(job_output),
        '--lang-in', str(config.sourceLang),
        '--lang-out', str(config.targetLang),
        '--config-file', runtime_config,
    ]
    api_type = config.api_type
    if getattr(config, 'failover_pool', None):
        if winexe:
            raise ValueError('多服务商自动切换需要配套的 Next Python 引擎。')
        cmd.extend(['--llm-failover-file', str(Path(runtime_config).with_name('providers.json'))])
        for entry in config.failover_pool[1:]:
            detail = entry['detail']
            if entry['engine'] == 'deepseek' and (
                is_deepseek_flash_model(detail['deepseek_model']) or
                detail.get('deepseek_reasoning_effort') not in (None, 'high', 'max')
            ):
                cmd.append(FLASH_PATCH_FLAG)
                break
    if api_type in NATIVE_API_PROTOCOLS:
        cmd.extend([NATIVE_API_PROTOCOL_FLAG, api_type])
    if glossary_path:
        cmd.extend(['--glossaries', glossary_path])
    # pdf2zh-next reads known PDF2ZH_ variables and ignores unknown ones.
    # Keep the preference local to this job, including the standalone EXE.
    watermark_env = {
        'PDF2ZH_WATERMARK_OUTPUT_MODE': 'no_watermark' if config.no_watermark else 'watermarked',
    }
    if config.skip_last_pages and config.skip_last_pages > 0:
        end = len(PdfReader(input_path).pages) - config.skip_last_pages
        if end < 1:
            raise ValueError('跳过尾页后没有可翻译的页面，请减小 skip_last_pages。')
        cmd.extend(['--pages', f'{1}-{end}'])
    if not plan.need_dual:
        cmd.append('--no-dual')
    if not plan.need_mono:
        cmd.append('--no-mono')
    if config.trans_first:
        cmd.append('--dual-translate-first')
    if config.skip_clean:
        cmd.append('--skip-clean')
    if config.disable_rich_text_translate:
        cmd.append('--disable-rich-text-translate')
    if config.enhance_compatibility:
        cmd.append('--enhance-compatibility')
    if plan.dual_mode == 'TB':
        cmd.append('--use-alternating-pages-dual')
    if config.table_mode is not None:
        cmd.extend(['--zotero-table-mode', config.table_mode])
    if config.math_compatibility:
        if winexe:
            print('⚠️ 数学兼容模式需要 Python 引擎；Windows 独立 EXE 本次使用原生翻译。')
        else:
            cmd.append('--zotero-math-compat')
    if config.ignore_cache:
        # 跳过翻译缓存: 每次都真实请求翻译服务(用户显式选择, 默认关闭)。
        cmd.append('--ignore-cache')
    if config.ocr:
        cmd.append('--ocr-workaround')
    if config.auto_ocr:
        cmd.append('--auto-enable-ocr-workaround')
    if config.font_family and config.font_family in ['serif', 'sans-serif', 'script']:
        cmd.extend(['--primary-font-family', config.font_family])
    if config.typography is not None:
        cmd.extend(['--typography', json.dumps(config.typography, allow_nan=False, separators=(',', ':'))])
    return cmd, watermark_env
