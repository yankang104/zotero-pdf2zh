"""Native-layout reference preservation without network calls or model assets."""
import sys
import subprocess
import multiprocessing
from tempfile import TemporaryDirectory
from pathlib import Path
from importlib.metadata import version, PackageNotFoundError
import unittest
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from packaging.version import Version

try:
    import numpy as np
except ImportError:
    np = None
import pymupdf

from utils import reference_layout
from utils.reference_layout import ReferenceLayoutModel, _reading_order, install_reference_layout_policy


def box(bounds, cls=0):
    return SimpleNamespace(xyxy=bounds, cls=cls, conf=np.float64(1))


class Model:
    stride = 32
    font_mapper = None

    def __init__(self, results):
        self.results = results

    def handle_document(self, pages, *_):
        for page in pages:
            yield page, self.results[page.page_number]


def fixture():
    doc = pymupdf.open()
    first = doc.new_page(width=600, height=800)
    for i in range(8):
        first.insert_text((50, 50 + 30 * i), f'Body paragraph number {i} remains translatable.')
    first.insert_text((50, 350), 'References')
    first.insert_text((50, 380), '[1] ReferenceAlpha. A research paper, 2021.')
    first.insert_text((50, 410), '[2] ReferenceBeta. Another paper, 2022.')
    second = doc.new_page(width=600, height=800)
    second.insert_text((50, 50), '[3] ReferenceGamma. Last paper, 2023.')
    second.insert_text((50, 90), 'Appendix A')
    second.insert_text((50, 120), 'Appendix prose must still be translated.')
    results = [SimpleNamespace(names={0: 'plain text'}, boxes=[box((40, 20, 560, 780))]) for _ in doc]
    pages = [SimpleNamespace(page_number=i) for i in range(len(doc))]
    return doc, results, pages


@unittest.skipIf(np is None, 'layout adapter requires the engine numpy dependency')
class NativeReferenceLayoutTests(unittest.TestCase):
    def test_repeated_unlabelled_footer_does_not_widen_bibliography(self):
        with pymupdf.open() as doc:
            for number in range(3):
                page = doc.new_page(width=600, height=800)
                if number == 0:
                    page.insert_text((155, 600), 'References')
                page.insert_text((155, 660), f'[{number+1}] Author. A research paper.')
                page.insert_text((175, 678), 'Same journal, same year.')
                page.insert_text((5 if number != 1 else 510, 796), 'Publisher mark', fontsize=7)
            entries = reference_layout._group_entries([
                (p.number, p.cropbox.width, reference_layout._records(p, None)) for p in doc
            ])
        self.assertEqual(len(entries), 3)
        for index in (0, 2):
            self.assertEqual(entries[index][0].bounds[0], 155)
            self.assertEqual(entries[index][0].lines[-1].unicode, 'Same journal, same year.')
        self.assertEqual(entries[1][0].lines[-1].unicode, 'Publisher mark')

    def test_changed_region_and_margin_end_a_list_without_a_section_title(self):
        def item(text, x, y, region):
            return reference_layout._ReferenceLine(text, 'text', (x, y, 280, y + 10), region=region)

        for indent in (40, 110):
            with self.subTest(indent=indent):
                entries = reference_layout._group_entries([
                    (0, 600, [item('Bibliography', 40, 25, 0),
                              item('[14] A. Author. Title', 40, 55, 1),
                              item('continues here.', 58, 67, 2),
                              item('https://example.org/resource', 58, 98, 3),
                              item('Independent text in a new block.', indent, 125, 4)]),
                    (1, 600, [item('New material on another page.', 40, 30, 1)]),
                ])
                self.assertEqual([line.unicode for entry in entries for part in entry
                                  for line in part.lines], ['[14] A. Author. Title',
                                    'continues here.', 'https://example.org/resource'])

    def test_marker_geometry_is_independent_of_font_scale_and_paint_order(self):
        for scale in (.7, 1., 1.6):
            for reversed_order in (True, False):
                with self.subTest(scale=scale, reversed_order=reversed_order), pymupdf.open() as doc:
                    page = doc.new_page(width=600, height=800)
                    page.insert_text((35, 45), 'Bibliography')
                    for i, marker in enumerate(('[8]', '(9)', '10.')):
                        parts = [(35, marker), (35 + 25 * scale, 'A. Rivers. Coastal change.')]
                        for x, text in (reversed(parts) if reversed_order else parts):
                            page.insert_text((x, 82 + 50 * i), text, fontsize=10 * scale)
                    records = reference_layout._records(page, None)
                    entries = reference_layout._group_entries([(0, 600, records)])
                    self.assertEqual([[' '.join(line.unicode.split()) for part in entry
                                       for line in part.lines] for entry in entries],
                                     [[f'{n} A. Rivers. Coastal change.'] for n in ('[8]', '(9)', '10.')])

    def test_similar_continuations_with_unrelated_numbers_are_not_folios(self):
        def record(text, y, label='text'):
            return reference_layout._ReferenceLine(text, label, (40, y, 355, y + 10))

        entries = reference_layout._group_entries([
            (1, 600, [record('Works cited', 40), record('[5] A. Author', 75),
                      record('Annual Report Volume 18', 125, 'abandon')]),
            (2, 600, [record('[6] B. Author', 75),
                      record('Annual Report Volume 23', 125, 'abandon')]),
        ])
        self.assertEqual([e[0].lines[-1].unicode for e in entries],
                         ['Annual Report Volume 18', 'Annual Report Volume 23'])

    def test_header_with_changing_folio_does_not_continue_reference(self):
        def record(text, y, label='text'):
            return reference_layout._ReferenceLine(text, label, (50, y, 450, y + 10))

        entries = reference_layout._group_entries([
            (0, 600, [record('Vol. 8 / Journal of Science 123', 30, 'abandon'),
                      record('References', 70), record('1. A. Paper', 95)]),
            (1, 600, [record('Vol. 8 / Journal of Science 124', 30, 'abandon'),
                      record('2 of 2', 45, 'abandon'),
                      record('2. B. Paper', 95)]),
        ])
        self.assertEqual([[line.unicode for part in entry for line in part.lines]
                          for entry in entries], [['1. A. Paper'], ['2. B. Paper']])

    def _split_layout(self, doc, page_limit, *, checkpoint=lambda: None):
        from babeldoc.format.pdf.split_manager import PageCountStrategy, SplitManager

        with TemporaryDirectory() as directory:
            source = Path(directory) / 'references.pdf'
            doc.save(source)
            prediction = SimpleNamespace(names={0: 'plain text'}, boxes=[box((40, 20, 560, 780))])
            config = SimpleNamespace(
                input_file=source,
                doc_layout_model=Model([prediction] * len(doc)),
                split_strategy=PageCountStrategy(page_limit),
                raise_if_cancelled=checkpoint,
                should_translate_page=lambda _: True,
            )
            engine = ModuleType('pdf2zh_next')
            engine.high_level = SimpleNamespace(create_babeldoc_config=lambda: config)
            with patch.dict(sys.modules, {'pdf2zh_next': engine}):
                restore = install_reference_layout_policy()
                try:
                    config = engine.high_level.create_babeldoc_config()
                    points = SplitManager(config).determine_split_points(config)
                    output = []
                    for point in points:
                        with pymupdf.open() as part:
                            part.insert_pdf(doc, from_page=point.start_page, to_page=point.end_page)
                            pages = [SimpleNamespace(page_number=i) for i in range(len(part))]
                            selected = []
                            for page, result in config.doc_layout_model.handle_document(pages, part, config, None):
                                selected.extend(
                                    (label, part[page.page_number].get_text(clip=layout.xyxy).strip())
                                    for layout in result.boxes
                                    if (label := result.names[layout.cls]).startswith('reference_entry:')
                                )
                            output.append((point.start_page, point.end_page, selected))
                finally:
                    restore()
        return output

    def test_split_keeps_reference_context_on_the_second_page(self):
        with pymupdf.open() as doc:
            first = doc.new_page(width=600, height=800)
            first.insert_text((50, 100), 'References')
            first.insert_text((50, 140), '[1] A. Author. Title continues')
            second = doc.new_page(width=600, height=800)
            second.insert_text((65, 80), 'onto the next page, 2024.')
            second.insert_text((50, 120), '[2] B. Author. A separate entry.')
            second.insert_text((50, 160), 'Appendix A')
            output = self._split_layout(doc, 1)
        self.assertEqual(output, [
            (0, 0, [('reference_entry:1:0', '[1] A. Author. Title continues')]),
            (1, 1, [('reference_entry:1:1', 'onto the next page, 2024.'),
                    ('reference_entry:2:0', '[2] B. Author. A separate entry.')]),
        ])

    def test_split_moves_a_cut_so_both_fragments_reach_the_same_part(self):
        with pymupdf.open() as doc:
            first = doc.new_page(width=600, height=800)
            first.insert_text((50, 100), 'References')
            first.insert_text((50, 140), '[1] A. Author. The complete first entry.')
            second = doc.new_page(width=600, height=800)
            second.insert_text((50, 750), '[2] B. Author. Title continues')
            third = doc.new_page(width=600, height=800)
            third.insert_text((65, 80), 'onto the next page, 2024.')
            third.insert_text((50, 120), '[3] C. Author. A separate entry.')
            output = self._split_layout(doc, 2)
        self.assertEqual(output, [
            (0, 0, [('reference_entry:1:0', '[1] A. Author. The complete first entry.')]),
            (1, 2, [('reference_entry:2:0', '[2] B. Author. Title continues'),
                    ('reference_entry:2:1', 'onto the next page, 2024.'),
                    ('reference_entry:3:0', '[3] C. Author. A separate entry.')]),
        ])

    def test_split_keeps_a_citation_together_across_a_blank_page(self):
        with pymupdf.open() as doc:
            doc.new_page().insert_text((50, 70), 'Introduction')
            page = doc.new_page()
            page.insert_text((50, 100), 'References')
            page.insert_text((50, 140), '[1] A. Author. Title continues')
            doc.new_page()
            page = doc.new_page()
            page.insert_text((65, 80), 'onto the last page.')
            output = self._split_layout(doc, 3)
        self.assertEqual(output, [
            (0, 0, []),
            (1, 3, [('reference_entry:1:0', '[1] A. Author. Title continues'),
                    ('reference_entry:1:1', 'onto the last page.')]),
        ])

    def test_numbered_table_rows_do_not_change_splits_without_a_reference_section(self):
        with pymupdf.open() as doc:
            for _ in range(3):
                page = doc.new_page()
                page.insert_text((50, 70), '1. Sample')
                page.insert_text((230, 70), 'Measurement')
                page.insert_text((50, 100), '2. Sample')
                page.insert_text((230, 100), 'Control')
            output = self._split_layout(doc, 2)
        self.assertEqual(output, [(0, 1, []), (2, 2, [])])

    def test_cancel_during_split_planning_stops_before_layout(self):
        class Cancelled(Exception):
            pass

        def checkpoint():
            raise Cancelled

        with pymupdf.open() as doc:
            doc.new_page()
            doc.new_page()
            with patch.object(Model, 'handle_document', side_effect=AssertionError('Layout started')):
                with self.assertRaises(Cancelled):
                    self._split_layout(doc, 1, checkpoint=checkpoint)

    def test_unreadable_text_in_preflight_keeps_cuts_and_preserves_reference_context(self):
        records = reference_layout._records

        def unreadable_in_preflight(page, prediction):
            if prediction is None:
                raise RuntimeError('Cannot extract text from the unprepared page')
            return records(page, prediction)

        doc, _, _ = fixture()
        with doc, patch.object(reference_layout, '_records', side_effect=unreadable_in_preflight):
            output = self._split_layout(doc, 1)
        self.assertEqual(output, [
            (0, 0, [('reference_entry:1:0', '[1] ReferenceAlpha. A research paper, 2021.'),
                    ('reference_entry:2:0', '[2] ReferenceBeta. Another paper, 2022.')]),
            (1, 1, [('reference_entry:3:0', '[3] ReferenceGamma. Last paper, 2023.')]),
        ])

    def test_complete_entries_across_blocks_columns_and_pages(self):
        with pymupdf.open() as doc:
            for _ in range(2):
                doc.new_page(width=600, height=800)
            first, second = doc[0], doc[1]
            # insert_text creates separate PDF text blocks. DOI and title
            # continuation lines still belong to the preceding entry.
            for x, y, text in (
                (50, 600, 'References'),
                (50, 630, '[1] A. Author. Wrapped title'),
                (65, 645, 'with its publication venue.'),
                (65, 660, 'https://doi.org/10.1000/example'),
                (50, 748, '[2] B. Author. This title carries on'),
                (345, 55, 'at the top of the right column.'),
                (345, 71, 'Optics Journal 5 (2025).'),
                (330, 748, '[3] C. Author. This title carries on'),
            ):
                first.insert_text((x, y), text, fontsize=10)
            for x, y, text in (
                (65, 55, 'at the top of the next page.'),
                (65, 71, 'doi: 10.1000/continuation'),
                (50, 110, '[4] D. Author. A single-line entry.'),
                (50, 150, 'Appendix A'),
                (50, 174, 'Appendix prose.'),
            ):
                second.insert_text((x, y), text, fontsize=10)
            for page in (first, second):
                page.insert_text((54, 24), 'Proceedings of the Society', fontsize=10)
                page.insert_text((50, 790), 'https://doi.org/10.1000/paper-itself', fontsize=9)
            predictions = [
                SimpleNamespace(names={0: 'plain text', 1: 'abandon'}, boxes=[
                    box((40, 10, 250, 32), 1),
                    box((40, 775, 250, 798), 1),
                    box((40, 20, 560, 780)),
                ])
                for _ in doc
            ]
            # The real detector sometimes labels bibliography blocks as abandon.
            # Their extracted entry numbers and reading order are still valid.
            predictions[0].boxes[:0] = [
                box((45, 610, 275, 670), 1),
                box((325, 730, 555, 765), 1),
            ]
            pages = [SimpleNamespace(page_number=i) for i in range(len(doc))]
            model = ReferenceLayoutModel(Model(predictions))
            grouped = []
            for page, result in model.handle_document(pages, doc, None, None):
                for layout in result.boxes:
                    label = result.names[layout.cls]
                    if label.startswith('reference_entry:'):
                        text = ' '.join(doc[page.page_number].get_text(clip=layout.xyxy).split())
                        grouped.append((label, text))
            self.assertEqual(grouped, [
                ('reference_entry:1:0', '[1] A. Author. Wrapped title with its publication venue. https://doi.org/10.1000/example'),
                ('reference_entry:2:0', '[2] B. Author. This title carries on'),
                ('reference_entry:2:1', 'at the top of the right column. Optics Journal 5 (2025).'),
                ('reference_entry:3:0', '[3] C. Author. This title carries on'),
                ('reference_entry:3:1', 'at the top of the next page. doi: 10.1000/continuation'),
                ('reference_entry:4:0', '[4] D. Author. A single-line entry.'),
            ])
            self.assertEqual((model.entry_count, model.fragment_count), (4, 6))

    def test_number_marker_in_a_separate_text_object_stays_with_its_entry(self):
        with pymupdf.open() as doc:
            page = doc.new_page(width=600, height=800)
            page.insert_text((50, 100), 'References')
            page.insert_text((50, 130), '1.', fontsize=9)
            page.insert_text((72, 130), 'A. Author. First title. Journal, 2023.', fontsize=9)
            page.insert_text((50, 160), '[2]', fontsize=9)
            page.insert_text((72, 160), 'B. Author. Second title. Journal, 2024.', fontsize=9)
            model = ReferenceLayoutModel(Model([
                SimpleNamespace(names={0: 'plain text'}, boxes=[box((40, 20, 560, 780))])
            ]))
            output = list(model.handle_document(
                [SimpleNamespace(page_number=0)], doc, None, None
            ))
            entries = [
                ' '.join(page.get_text(clip=layout.xyxy).split())
                for layout in output[0][1].boxes
                if output[0][1].names[layout.cls].startswith('reference_entry:')
            ]
            self.assertEqual(model.entry_count, 2)
            self.assertEqual(len(entries), 2)
            self.assertTrue(entries[0].startswith('1. A. Author.'))
            self.assertTrue(entries[1].startswith('[2] B. Author.'))

    def test_policy_survives_worker_startup(self):
        try:
            available = (Version(version('pdf2zh-next')).public == '2.10.2'
                         and Version(version('BabelDOC')).public in {'0.7.1', '0.8.2'})
        except PackageNotFoundError:
            available = False
        if not available:
            self.skipTest('requires pdf2zh-next 2.10.2 / BabelDOC 0.7.1 or 0.8.2')
        for method in multiprocessing.get_all_start_methods():
            for mode in ('native', 'simulate-support', 'simulate-no-support'):
                with self.subTest(method=method, mode=mode):
                    result = subprocess.run([sys.executable, str(Path(__file__).parent /
                        'fixtures/reference_process_probe.py'), method, mode], capture_output=True, text=True, timeout=60)
                    self.assertEqual(result.returncode, 0, result.stderr)

    def test_mixed_page_and_appendix_keep_entry_boxes_around_references_only(self):
        doc, results, pages = fixture()
        with doc:
            model = ReferenceLayoutModel(Model(results))
            outputs = list(model.handle_document(pages, doc, None, None))
            self.assertEqual(model.entry_count, 3)
            for page, result in outputs:
                self.assertIsNot(result, results[page.page_number])
                selected = [b for b in result.boxes if result.names[b.cls].startswith('reference_entry:')]
                self.assertEqual(len(selected), 2 if page.page_number == 0 else 1)
                for b in selected:
                    text = doc[page.page_number].get_text(clip=b.xyxy)
                    self.assertIn('Reference', text)
                    self.assertNotIn('Appendix', text)
                    self.assertNotIn('Body', text)
            self.assertTrue(all(len(r.boxes) == 1 and len(r.names) == 1 for r in results))

    def test_two_columns_keep_right_column_references_and_resume_at_appendix(self):
        doc, results, pages = fixture()
        with doc:
            page = doc[0]
            # Bibliography starts in the left column and continues at the top
            # of the right column; sorting only by y would miss these entries.
            page.insert_text((330, 50), '[3] RightAlpha, 2023.', fontsize=9)
            page.insert_text((330, 80), '[4] RightBeta, 2024.', fontsize=9)
            page.insert_text((330, 120), 'Appendix A', fontsize=9)
            page.insert_text((330, 150), 'Appendix remains translatable.', fontsize=9)
            model = ReferenceLayoutModel(Model(results))
            outputs = list(model.handle_document(pages[:1], doc, None, None))
            selected = [b for b in outputs[0][1].boxes if outputs[0][1].names[b.cls].startswith('reference_entry:')]
            self.assertEqual(len(selected), 4)
            entries = ''.join(page.get_text(clip=b.xyxy) for b in selected)
            self.assertIn('RightAlpha', entries)
            self.assertNotIn('Appendix', entries)

    def test_caption_boundary_even_when_title_is_not_detected(self):
        doc, results, pages = fixture()
        with doc:
            # Reproduce arXiv 1706.03762v7: next section title is classified
            # as figure_caption, not title. It must end the bibliography.
            page = doc.new_page(width=600, height=800)
            page.insert_text((50, 50), 'Attention Visualizations')
            page.insert_text((50, 100), 'Caption and additional content.')
            # Remove the explicit appendix on page 2 for this boundary test.
            doc.delete_page(1)
            pages = [SimpleNamespace(page_number=i) for i in range(2)]
            results[1] = SimpleNamespace(names={0: 'figure_caption'}, boxes=[box((40, 20, 560, 150))])
            model = ReferenceLayoutModel(Model(results))
            outputs = list(model.handle_document(pages, doc, None, None))
            self.assertEqual(model.entry_count, 2)
            self.assertIs(outputs[1][1], results[1])

    def test_rotation_preserves_reference_detection_in_unrotated_coordinates(self):
        doc, results, pages = fixture()
        with doc:
            doc[0].set_rotation(90)
            model = ReferenceLayoutModel(Model(results))
            outputs = list(model.handle_document(pages, doc, None, None))
            selected = [b for b in outputs[0][1].boxes if outputs[0][1].names[b.cls].startswith('reference_entry:')]
            self.assertEqual(model.entry_count, 3)
            self.assertIn('ReferenceAlpha', doc[0].get_text(clip=selected[0].xyxy))

    def test_same_baseline_uses_horizontal_order_even_with_different_fonts(self):
        with pymupdf.open() as doc:
            page = doc.new_page()
            page.insert_text((80, 60), 'Library.', fontsize=11, fontname='hebo')
            page.insert_text((40, 60), '[31] F.', fontsize=9, fontname='tiro')
            lines = _reading_order(reference_layout._records(page, None), page.rect.width)
            self.assertEqual([line.unicode for line in lines], ['[31] F.', 'Library.'])

    def test_reading_order_stays_column_major(self):
        def item(name, bounds):
            return SimpleNamespace(unicode=name, bounds=bounds)
        items = [item('right2', (330, 200, 560, 220)), item('left2', (40, 200, 270, 220)),
                 item('right1', (330, 100, 560, 120)), item('left1', (40, 100, 270, 120)),
                 item('full', (40, 50, 560, 70))]
        self.assertEqual([p.unicode for p in _reading_order(items, 600)],
                         ['full', 'left1', 'left2', 'right1', 'right2'])

    def test_factory_preserves_rpc_character_requirements_and_restores_hooks(self):
        engine = ModuleType('pdf2zh_next')
        native_model = Model([])
        native_model.font_mapper = 'old'
        native = lambda: SimpleNamespace(doc_layout_model=native_model)
        engine.high_level = SimpleNamespace(create_babeldoc_config=native)
        babel = ModuleType('babeldoc')
        needs = lambda model: model is native_model
        babel.rust_layout_service = SimpleNamespace(needs_characters=needs)
        with patch.dict(sys.modules, {'pdf2zh_next': engine, 'babeldoc': babel}):
            restore = install_reference_layout_policy()
            try:
                config = engine.high_level.create_babeldoc_config()
                self.assertIsInstance(config.doc_layout_model, ReferenceLayoutModel)
                self.assertTrue(config.translate_references)
                self.assertTrue(babel.rust_layout_service.needs_characters(config.doc_layout_model))
                config.doc_layout_model.font_mapper = 'new'
                self.assertEqual(native_model.font_mapper, 'new')
                self.assertEqual(config.doc_layout_model.stride, 32)
            finally:
                restore()
            self.assertIs(engine.high_level.create_babeldoc_config, native)
            self.assertIs(babel.rust_layout_service.needs_characters, needs)


if __name__ == '__main__':
    unittest.main()
