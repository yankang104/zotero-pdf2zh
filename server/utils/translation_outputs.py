"""Resolve user products and the base PDFs required to generate them."""

import os
import shutil
from dataclasses import dataclass


@dataclass(frozen=True)
class OutputPlan:
    products: tuple[str, ...]
    dual_mode: str

    @property
    def need_mono(self):
        return "mono" in self.products or "mono_cut" in self.products

    @property
    def need_dual(self):
        return any(name in self.products for name in ("dual", "dual_cut", "crop_compare", "compare"))


def plan_outputs(config) -> OutputPlan:
    names = ("mono", "dual", "mono_cut", "dual_cut", "crop_compare", "compare")
    return OutputPlan(tuple(name for name in names if getattr(config, name)), config.dual_mode)


def select_wenyi_editions(config) -> tuple[str, ...]:
    editions = []
    if config.mono and not config.no_mono:
        editions.append("mono")
    if config.dual and not config.no_dual:
        editions.append("dual")
    return tuple(editions)


@dataclass(frozen=True)
class TranslationProducts:
    files: list[str]
    verified_sources: tuple[str, ...] = ()
    quality: dict | None = None


def native_dual_mode(config):
    if config.engine == 'pdf2zh':
        return 'LR' if config.babeldoc else 'TB'
    return config.dual_mode


def dual_mode_from_filename(path, native_mode):
    name = os.path.basename(path).lower()
    if name.endswith('.lr_dual.pdf'):
        return 'LR'
    if name.endswith(('.tb_dual.pdf', '-dual.pdf')):
        return 'TB'
    return native_mode


def preserve_page_order(config):
    source_order = config.dual_source_trans_first
    return source_order is None or config.trans_first == source_order


def convert_dual_layout(cropper, source, source_mode, target_mode, config):
    if source_mode == target_mode:
        return source
    if target_mode == 'TB':
        _, alternating = cropper.pdf_dual_mode(source, 'LR', 'TB')
        return alternating
    side_by_side, _ = cropper.pdf_dual_mode(source, 'TB', 'LR', trans_first=preserve_page_order(config))
    return side_by_side


def write_side_by_side(cropper, source, source_mode, target, config):
    if source_mode == 'LR':
        shutil.copyfile(source, target)
    else:
        cropper.merge_pdf(source, target, trans_first=preserve_page_order(config))


def build_comparison(cropper, source, source_mode, target, product, config):
    if product == 'compare':
        write_side_by_side(cropper, source, source_mode, target, config)
        return
    alternating = convert_dual_layout(cropper, source, source_mode, 'TB', config)
    cropper.crop_pdf(config, alternating, 'dual', target, product)


def build_products(plan, mono, dual, config, *, cropper, filename, quality=None):
    native_mode = native_dual_mode(config)
    layouts = {native_mode: dual}

    def dual_in_mode(mode):
        if mode not in layouts:
            layouts[mode] = convert_dual_layout(cropper, dual, native_mode, mode, config)
        return layouts[mode]

    files = []
    for name in plan.products:
        if name == 'mono':
            files.append(mono)
        elif name == 'dual':
            files.append(dual_in_mode(plan.dual_mode))
        elif name == 'compare':
            mode = 'LR' if config.engine == 'pdf2zh' else native_mode
            source = dual_in_mode(mode)
            target = filename(source, 'compare')
            write_side_by_side(cropper, source, mode, target, config)
            files.append(target)
        else:
            source, kind = (mono, 'mono') if name == 'mono_cut' else (dual_in_mode('TB'), 'dual')
            product = name.replace('_', '-')
            target = filename(source, product)
            cropper.crop_pdf(config, source, kind, target, product)
            files.append(target)
    verified_sources = tuple(path for path in (mono, dual) if path)
    return TranslationProducts(files, verified_sources, quality)
