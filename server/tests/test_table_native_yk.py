"""Exercise the YK Rust PDF pipeline with local layout and translation fixtures."""

import tempfile
import unittest
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

import numpy as np
import pymupdf

from utils.table_runtime import table_policy_supported


class FigureAndTable:
    def handle_document(self, pages, pdf, config, save_debug_image):
        from babeldoc.docvision.base_doclayout import YoloBox, YoloResult

        for page in pages:
            yield page, YoloResult(
                {0: "figure", 1: "table", 2: "table_cell", 3: "figure_caption"},
                boxes=[
                    YoloBox(xyxy=np.array(box, dtype=float), conf=np.float64(1), cls=kind)
                    for kind, box in enumerate(
                        [(15, 15, 310, 80), (15, 85, 310, 115), (20, 90, 90, 110), (15, 125, 310, 160)]
                    )
                ],
            )


class LocalTranslator:
    def __init__(self):
        self.requests = []

    def do_llm_translate(self, text):
        raise NotImplementedError  # Use the plain translation callback.

    def translate(self, text, **kwargs):
        self.requests.append(text)
        return {"Figure caption": "图注说明", "Dataset": "翻译" * 11000}.get(text, text)

    def get_formular_placeholder(self, identifier):
        return f"{{v{identifier}}}", rf"\{{v{identifier}\}}"

    def get_rich_text_left_placeholder(self, identifier):
        return f"<b{identifier}>", f"<b{identifier}>"

    def get_rich_text_right_placeholder(self, identifier):
        return f"</b{identifier}>", f"</b{identifier}>"


def glyphs(page, clip):
    return [
        (char["c"], char["origin"], char["bbox"], span["font"], span["size"])
        for block in page.get_text("rawdict", clip=clip)["blocks"]
        for line in block.get("lines", [])
        for span in line["spans"]
        for char in span["chars"]
    ]


class NativeYKTableTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            installed = version("BabelDOC")
        except PackageNotFoundError:
            raise unittest.SkipTest("BabelDOC is not installed") from None
        if installed != "0.8.2+yk.16":
            raise unittest.SkipTest("Requires the YK BabelDOC 0.8.2+yk.16 engine")

        from babeldoc.assets import assets
        from babeldoc.format.pdf.high_level import translate
        from babeldoc.format.pdf.translation_config import TranslationConfig

        # The engine otherwise downloads missing or corrupt fonts on demand.
        for name in set().union(*assets.get_font_family("zh-CN").values()):
            path = assets.get_cache_file_path(name, "fonts")
            if not assets.verify_file(path, assets.EMBEDDING_FONT_METADATA[name]["sha3_256"]):
                raise unittest.SkipTest(f"Requires cached BabelDOC font {name}")

        figure = (15, 15, 310, 80)
        cell = (20, 85, 90, 115)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            source = Path(directory) / "table.pdf"
            with pymupdf.open() as pdf:
                page = pdf.new_page(width=340, height=180)
                page.insert_text((25, 30), "Label", fontsize=10)
                for x, value in [(25, "0.2480"), (100, "0.4521"), (175, "0.8825")]:
                    page.insert_text((x, 60), value, fontsize=10)
                page.insert_text((25, 102), "Dataset", fontsize=10)
                page.insert_text((25, 145), "Figure caption", fontsize=10)
                pdf.save(source)
                cls.source_figure = glyphs(page, figure)
                cls.source_cell = glyphs(page, cell)

            translator = LocalTranslator()
            config = TranslationConfig(
                translator, source, "en", "zh-CN", FigureAndTable(), no_dual=True,
                output_dir=directory, working_dir=Path(directory) / "work",
                pool_max_workers=1, auto_extract_glossary=False, use_rich_pbar=False,
                skip_scanned_detection=True, skip_clean=True,
            )
            config.translate_table_text = True
            result = translate(config)
            cls.requests = translator.requests
            cls.quality = result.quality
            with pymupdf.open(result.mono_pdf_path) as pdf:
                cls.output_figure = glyphs(pdf[0], figure)
                cls.output_cell = glyphs(pdf[0], cell)
                cls.text = pdf[0].get_text()

    def assert_glyphs_preserved(self, output, source):
        for actual, expected in zip(output, source, strict=True):
            self.assertEqual(actual[0], expected[0])
            self.assertEqual(actual[3:], expected[3:])
            # PDF coordinate serialization can round individual glyph advances.
            np.testing.assert_allclose(
                actual[1] + actual[2], expected[1] + expected[2], rtol=0, atol=0.001
            )

    def test_figure_label_and_numbers_keep_glyphs_while_caption_translates(self):
        self.assertFalse(table_policy_supported())  # No legacy fixed-mode hooks.
        self.assertCountEqual(self.requests, ["Figure caption", "Dataset"])
        self.assertIn("图注说明", self.text)
        self.assertIn("Label", self.text)
        self.assertEqual(len(self.source_figure), 23)
        self.assert_glyphs_preserved(self.output_figure, self.source_figure)

    def test_oversized_table_translation_keeps_original_glyphs_and_reports_page(self):
        self.assertIn("Dataset", self.requests)
        self.assertIn("Dataset", self.text)
        self.assertNotIn("翻译", self.text)
        self.assertEqual(len(self.source_cell), 7)
        self.assert_glyphs_preserved(self.output_cell, self.source_cell)
        self.assertEqual(self.quality, {
            "outcome": "partial", "translated": 1, "unresolved": 1, "pages": [1],
        })
