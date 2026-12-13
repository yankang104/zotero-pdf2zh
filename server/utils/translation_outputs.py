"""Resolve user products and the base PDFs required to generate them."""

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


def build_next_products(plan: OutputPlan, mono, dual, config, *, cropper, filename, validate):
    """Build the requested products in plan order from verified Next PDFs."""
    products = {'mono': mono, 'dual': dual}
    tb = dual
    if plan.dual_mode == 'LR' and ('dual_cut' in plan.products or 'crop_compare' in plan.products):
        _, tb = cropper.pdf_dual_mode(dual, 'LR', 'TB')
        validate([tb])
    for key, source, kind in (
        ('mono_cut', mono, 'mono'), ('dual_cut', tb, 'dual'), ('crop_compare', tb, 'dual'),
    ):
        if key in plan.products:
            product = key.replace('_', '-')
            target = filename(source, product)
            cropper.crop_pdf(config, source, kind, target, product)
            products[key] = target
    if 'compare' in plan.products:
        target = filename(dual, 'compare')
        if plan.dual_mode == 'LR':
            shutil.copyfile(dual, target)
        else:
            cropper.merge_pdf(dual, target, trans_first=config.trans_first == config.dual_source_trans_first)
        products['compare'] = target
    return [products[key] for key in plan.products]
