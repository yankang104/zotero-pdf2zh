import contextlib
import io
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import pymupdf

from utils.config import Config
from utils.cropper import Cropper


class CropRenderingTests(unittest.TestCase):
    def test_default_crop_preserves_text_inside_the_outer_margins(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "narrow-margins.pdf"
            with pymupdf.open() as document:
                for label in ("Source", "Target"):
                    page = document.new_page(width=640, height=420)
                    page.insert_text((32, 18), f"{label} left")
                    page.insert_text((556, 411), f"{label} right")
                document.save(source)
            for product in ("origin-cut", "mono-cut", "dual-cut", "crop-compare"):
                with self.subTest(product=product), contextlib.redirect_stdout(io.StringIO()):
                    result = Path(directory) / f"{product}.pdf"
                    Cropper().crop_pdf(Config({}), source, "dual", result, product)
                    with pymupdf.open(result) as document:
                        lines = [line for page in document for line in page.get_text().splitlines()]
                        self.assertCountEqual(lines, ["Source left", "Source right", "Target left", "Target right"])

    def test_default_crop_preserves_scanned_and_vector_content_at_page_edges(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "edge-artwork.pdf"
            result = Path(directory) / "columns.pdf"
            with pymupdf.open() as document:
                artwork = document.new_page(width=640, height=420)
                artwork.draw_rect((4, 6, 28, 18), color=None, fill=(0, 0, 0))
                scan = artwork.get_pixmap()
                scanned_page = document.new_page(width=640, height=420)
                scanned_page.insert_image(scanned_page.rect, pixmap=scan)
                document.save(source)
            with contextlib.redirect_stdout(io.StringIO()):
                Cropper().crop_pdf(Config({}), source, "origin", result, "origin-cut")
            with pymupdf.open(result) as document:
                for page_number in (0, 2):
                    with self.subTest(page=page_number):
                        pixels = document[page_number].get_pixmap(colorspace=pymupdf.csGRAY)
                        self.assertEqual(sum(value < 128 for value in pixels.samples), 24 * 12)

    def test_requested_crop_margins_override_automatic_content_bounds(self):
        with pymupdf.open() as document:
            page = document.new_page(width=640, height=420)
            page.insert_text((32, 18), "Trim this header")
            page.insert_text((64, 92), "Keep this body")
            config = Config({"pdf_w_offset": 40, "pdf_h_offset": 20})
            left, right, width, height = Cropper()._get_clips(page, config)
            self.assertEqual(left, pymupdf.Rect(40, 20, 328, 400))
            self.assertEqual(right, pymupdf.Rect(312, 20, width - 40, height - 20))

    def test_automatic_margins_preserve_blank_space_limits_and_explicit_axes(self):
        with pymupdf.open() as document:
            page = document.new_page(width=640, height=420)
            cropper = Cropper()
            original_left = pymupdf.Rect(40, 20, 328, 400)
            self.assertEqual(cropper._get_clips(page, Config({}))[0], original_left)
            page.insert_text((80, 90), "Inside")
            self.assertEqual(cropper._get_clips(page, Config({}))[0], original_left)
            page.insert_text((32, 18), "Near edge")
            horizontal = cropper._get_clips(page, Config({"pdf_w_offset": 0}))[0]
            self.assertEqual(horizontal.x0, 0)
            self.assertLess(horizontal.y0, 18)
            vertical = cropper._get_clips(page, Config({"pdf_h_offset": 20}))[0]
            self.assertEqual(vertical.y0, 20)
            self.assertLess(vertical.x0, 32)

    def test_crop_modes_keep_links_aligned_with_nonzero_cropbox_and_rotation(self):
        config = SimpleNamespace(pdf_w_offset=20, pdf_h_offset=15, pdf_offset_ratio=5)
        with tempfile.TemporaryDirectory() as tmp:
            for source_rotation in (0, 90, 180, 270):
                for target_rotation in (0, 90, 180, 270):
                    with self.subTest(source_rotation=source_rotation, target_rotation=target_rotation):
                        self.check_cropped_links(tmp, config, source_rotation, target_rotation)

    def check_cropped_links(self, tmp, config, source_rotation, target_rotation):
        source = Path(tmp) / "cropped-rotated.pdf"
        with pymupdf.open() as doc:
            for word in ("SOURCE", "TARGET"):
                page = doc.new_page(width=500, height=600)
                page.insert_text((130, 340), word)
            target = doc[1].search_for("TARGET")[0]
            point = (target.tl + target.br) / 2
            doc[0].insert_link({
                "kind": pymupdf.LINK_GOTO,
                "from": doc[0].search_for("SOURCE")[0],
                "page": 1,
                "to": point,
            })
            for page, rotation in zip(doc, (source_rotation, target_rotation)):
                page.set_cropbox(pymupdf.Rect(30, 40, 430, 540))
                page.set_rotation(rotation)
            doc.save(source)

        with pymupdf.open(source) as doc:
            link = doc[0].get_links()[0]
            visible_source = doc[0].search_for("SOURCE")[0] * doc[0].rotation_matrix
            visible_target = doc[1].search_for("TARGET")[0] * doc[1].rotation_matrix
            self.assertIn((visible_source.tl + visible_source.br) / 2, link["from"])
            self.assertIn(link["to"], visible_target)

        for mode in ("mono-cut", "dual-cut", "crop-compare", "compare"):
            result = Path(tmp) / f"{mode}.pdf"
            with self.subTest(mode=mode), contextlib.redirect_stdout(io.StringIO()):
                if mode == "compare":
                    Cropper().merge_pdf(source, result)
                else:
                    Cropper().crop_pdf(config, source, "dual", result, mode)
                with pymupdf.open(result) as output:
                    links = [(page.number, link) for page in output for link in page.get_links()]
                    self.assertEqual(len(links), 1)
                    origin, link = links[0]
                    source_text = output[origin].search_for("SOURCE")
                    target_text = output[link["page"]].search_for("TARGET")
                    self.assertEqual(len(source_text), 1)
                    self.assertEqual(len(target_text), 1)
                    self.assertIn((source_text[0].tl + source_text[0].br) / 2, link["from"])
                    self.assertIn(link["to"], target_text[0])

    def test_crop_modes_keep_links_aligned_on_rotated_pages_of_different_sizes(self):
        config = SimpleNamespace(pdf_w_offset=20, pdf_h_offset=15, pdf_offset_ratio=5)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "rotated.pdf"
            with pymupdf.open() as doc:
                for width, height, word, start in (
                    (300, 400, "SOURCE", (60, 305)), (330, 440, "TARGET", (110, 70)),
                ):
                    page = doc.new_page(width=width, height=height)
                    page.insert_text(start, word)
                target = doc[1].search_for("TARGET")[0]
                point = (target.tl + target.br) / 2
                doc[0].insert_link({"kind": pymupdf.LINK_GOTO, "from": doc[0].search_for("SOURCE")[0],
                                    "page": 1, "to": point})
                raw_dest = f"[{doc.page_xref(1)} 0 R /XYZ {point.x} {440-point.y} 0]"
                doc.xref_set_key(doc.pdf_catalog(), "Names", f"<</Dests<</Names[(label){raw_dest}]>>>>")
                doc.xref_set_key(doc[0].annot_xrefs()[0][0], "A/D", "(label)")
                doc[0].set_rotation(90)
                doc[1].set_rotation(270)
                doc.save(source)
            for mode in ("mono-cut", "dual-cut", "crop-compare", "compare"):
                result = Path(tmp) / f"{mode}.pdf"
                with self.subTest(mode=mode), contextlib.redirect_stdout(io.StringIO()):
                    if mode == "compare":
                        Cropper().merge_pdf(source, result)
                    else:
                        Cropper().crop_pdf(config, source, "dual", result, mode)
                    with pymupdf.open(result) as output:
                        links = [(p.number, link) for p in output for link in p.get_links()]
                        self.assertEqual(len(links), 1)
                        origin, link = links[0]
                        text = output[origin].search_for("SOURCE")[0]
                        self.assertIn((text.tl + text.br) / 2, link["from"])
                        self.assertIn(link["to"], output[link["page"]].search_for("TARGET")[0])

    def test_split_and_merge_remap_link_rectangles_and_cross_page_destinations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wide = root / "reading.LR_dual.pdf"
            uri = "https://example.org/paper)a\\b"
            rows = (("FIRST", "SECOND"), ("THIRD", "FOURTH"))
            with pymupdf.open() as doc:
                for left, right in rows:
                    p = doc.new_page(width=400, height=220)
                    p.insert_text((30, 90), left)
                    p.insert_text((230, 90), right)
                doc[0].insert_link({"kind": pymupdf.LINK_GOTO, "from": doc[0].search_for("SECOND")[0],
                                    "page": 1, "to": pymupdf.Point(230, 81)})
                doc[1].insert_link({"kind": pymupdf.LINK_URI, "from": doc[1].search_for("THIRD")[0],
                                    "uri": "https://example.org/paper"})
                doc.xref_set_key(doc[1].annot_xrefs()[0][0], "A/URI", pymupdf.get_pdf_str(uri))
                doc.save(wide)
            with contextlib.redirect_stdout(io.StringIO()):
                _, alternating = Cropper().pdf_dual_mode(wide, "LR", "TB")
                paired = root / "paired.pdf"
                Cropper().merge_pdf(alternating, paired, trans_first=False)
            for path, origin, destination, target_x, uri_page in (
                (alternating, 1, 3, 30, 2), (paired, 0, 1, 30, 1),
            ):
                with self.subTest(path=path), pymupdf.open(path) as doc:
                    jumps = [link for link in doc[origin].get_links() if link["kind"] == pymupdf.LINK_GOTO]
                    self.assertEqual(len(jumps), 1)
                    self.assertTrue(jumps[0]["from"].intersects(doc[origin].search_for("SECOND")[0]))
                    self.assertEqual(jumps[0]["page"], destination)
                    self.assertAlmostEqual(jumps[0]["to"].x, target_x, places=2)
                    uris = [link for link in doc[uri_page].get_links() if link["kind"] == pymupdf.LINK_URI]
                    self.assertEqual([link["uri"] for link in uris], [uri])
                    self.assertTrue(uris[0]["from"].intersects(doc[uri_page].search_for("THIRD")[0]))

    def test_both_columns_remain_visible_after_crop_compare(self):
        # Exercise actual PDF serialization and raster rendering, not just text
        # extraction: selectable text alone does not establish visibility.
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "sample.TB_dual.pdf"
            result = Path(tmp) / "sample.crop-compare.pdf"
            labels = (("ORIGINAL_LEFT", "ORIGINAL_RIGHT"), ("TRANSLATED_LEFT", "TRANSLATED_RIGHT"))
            with pymupdf.open() as document:
                for left, right in labels:
                    page = document.new_page(width=600, height=800)
                    page.insert_text((90, 180), left, fontsize=12, color=(0, 0, 0))
                    page.insert_text((370, 180), right, fontsize=12, color=(0, 0, 0))
                document.save(source)
            config = SimpleNamespace(pdf_w_offset=40, pdf_h_offset=20, pdf_offset_ratio=5)
            with contextlib.redirect_stdout(io.StringIO()):
                Cropper().crop_pdf(config, str(source), "dual", str(result), "crop-compare")
            with pymupdf.open(result) as document:
                self.assertEqual(len(document), 2)
                for index, page in enumerate(document):
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), colorspace=pymupdf.csGRAY)
                    matrix = page.rect.torect(pix.irect)
                    for pair in labels:
                        hits = page.search_for(pair[index])
                        self.assertEqual(len(hits), 1)
                        white_fraction, _ = pix.color_topusage(clip=hits[0] * matrix)
                        self.assertLess(white_fraction, 0.98, f"Invisible text: {pair[index]}")


if __name__ == "__main__":
    unittest.main()
