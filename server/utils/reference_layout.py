"""Group physical bibliography lines into entries for BabelDOC translation."""
from __future__ import annotations

import copy
import logging
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from types import SimpleNamespace

logger = logging.getLogger(__name__)

REFERENCE_HEADINGS = {
    'references', 'reference list', 'bibliography', 'works cited', 'literature cited',
    'references cited', 'cited literature', 'references and notes', 'further reading',
    'references and links', '参考文献',
}
POST_REFERENCE_HEADINGS = {
    'appendix', 'appendices', 'online appendix', 'web appendix',
    'supplement', 'supplementary material', 'supplementary materials',
    'supplementary information', 'supporting information', 'data availability',
    'data availability statement', 'acknowledgment', 'acknowledgement',
    'acknowledgments', 'acknowledgements', 'author contributions', 'funding',
    'conflict of interest', 'conflicts of interest', 'competing interests',
    'declarations', 'additional information', 'figure legends', 'figure captions',
    'table captions', 'biographies', 'author biographies', 'authors’ biographies',
}
HEADING_LABELS = {
    'title', 'heading', 'section', 'section heading', 'section title',
    'chapter title', 'chapter heading',
}
CAPTION_LABELS = {'table caption', 'figure caption', 'image caption'}
NOISE_LABELS = {
    'header', 'footer', 'page', 'page number', 'page header',
    'page footer', 'page header hybrid', 'page footer hybrid', 'page number hybrid',
}

_NUMBERED_START = re.compile(r'^(?:\[\s*\d{1,4}\s*\]\s*|\d{1,4}[.)]\s+)')
_AUTHOR_START = re.compile(
    r"^(?:[A-Z][\w'’\-]+,\s*[A-Z]|[A-Z][\w'’\-]+\s+et\s+al\."
    r"|[A-Z][\w'’\-]+\s+and\s+[A-Z][\w'’\-]+.*\b(?:19|20)\d{2}[a-z]?\b)"
)
_APPENDIX_HEADING = re.compile(
    r'^(?:appendix|online appendix|web appendix|supplementary|supplement|'
    r'supporting information)\s+[a-z0-9](?:[.:\s]|$)'
)
_LETTER_HEADING = re.compile(r'^[a-z](?:[.)])?\s+[a-z][a-z0-9\s,:()\-]{3,}$')


@dataclass(frozen=True)
class _ReferenceLine:
    unicode: str
    layout_label: str
    bounds: tuple[float, float, float, float]


@dataclass
class _ReferenceFragment:
    entry_id: int
    fragment_id: int
    page: int
    column: int
    lines: list[_ReferenceLine]

    @property
    def bounds(self):
        return (
            min(line.bounds[0] for line in self.lines),
            min(line.bounds[1] for line in self.lines),
            max(line.bounds[2] for line in self.lines),
            max(line.bounds[3] for line in self.lines),
        )


@dataclass
class _ReferenceContext:
    active: bool = False
    heading_page: int | None = None
    style: str | None = None
    entry_id: int = 0
    next_fragment_id: int | None = None


def _normalize(text):
    text = re.sub(r'\s+', ' ', text).strip().casefold()
    text = re.sub(r'^(?:section\s+)?\d+(?:\.\d+)*[.)]?\s+', '', text)
    return text.strip(' .:：;；-–—_')


def _noise(line):
    return (
        line.layout_label in NOISE_LABELS
        or bool(re.fullmatch(r'\d{1,7}|[ivxlcdm]{1,7}', line.unicode, re.I))
    )


def _entry_style(text):
    if _NUMBERED_START.match(text):
        return 'numbered'
    if _AUTHOR_START.match(text):
        return 'author'
    return None


def _ends_reference_list(line, normalized, first_on_next_page):
    return (
        normalized in POST_REFERENCE_HEADINGS
        or bool(_APPENDIX_HEADING.match(normalized))
        or (
            line.layout_label in HEADING_LABELS
            and bool(_LETTER_HEADING.match(normalized))
        )
        or (
            first_on_next_page
            and line.layout_label in HEADING_LABELS | CAPTION_LABELS
        )
    )


def _layout_label(bounds, result):
    x0, y0, x1, y1 = bounds
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    labels = []
    for box in result.boxes:
        a, b, c, d = map(float, box.xyxy)
        name = str(result.names[box.cls]).lower().replace('_', ' ')
        if a <= cx <= c and b <= cy <= d:
            labels.append(name)
    for label in labels:
        if label in HEADING_LABELS | CAPTION_LABELS | NOISE_LABELS:
            return label
    return labels[0] if labels else 'text'


def _records(native, result):
    """Read physical lines and retain the geometry used by the layout model."""
    import pymupdf

    records = []
    flags = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    for block in native.get_text('dict', flags=flags)['blocks']:
        for line in block.get('lines', []):
            text = ''.join(span.get('text', '') for span in line.get('spans', [])).strip()
            if text:
                bounds = tuple(line['bbox'])
                layout_label = 'text' if result is None else _layout_label(bounds, result)
                records.append(_ReferenceLine(text, layout_label, bounds))
    return records


def _has_two_columns(records, width):
    left = [p for p in records if p.bounds[0] < width * .4 and p.bounds[2] < width * .55]
    right = [p for p in records if p.bounds[0] >= width * .45]
    return len(left) >= 2 and len(right) >= 2


def _reading_order(records, width):
    # Read each column in full within bands separated by full-width blocks.
    if not _has_two_columns(records, width):
        return sorted(records, key=lambda p: (p.bounds[1], p.bounds[0]))
    spanning = sorted((p for p in records if p.bounds[0] < width * .4 and p.bounds[2] > width * .6),
                      key=lambda p: p.bounds[1])
    output, remaining = [], list(records)
    for separator in spanning:
        band = [p for p in remaining if p is not separator and p.bounds[1] < separator.bounds[1]]
        output.extend(sorted(band, key=lambda p: (p.bounds[0] >= width * .45, p.bounds[1], p.bounds[0])))
        output.append(separator)
        removed = {id(p) for p in band} | {id(separator)}
        remaining = [p for p in remaining if id(p) not in removed]
    output.extend(sorted(remaining, key=lambda p: (p.bounds[0] >= width * .45, p.bounds[1], p.bounds[0])))
    return output


def _line_position_key(line):
    x, y = line.bounds[:2]
    # A page number separated from the running footer changes on each page.
    text = re.sub(r'\s{2,}\d+$', '', line.unicode)
    return ' '.join(text.split()), round(x), round(y)


def _group_entries(pages, context=None):
    """Return one list of page/column fragments for each bibliography entry."""
    if context is None:
        context = _ReferenceContext()
    # The detector uses 'abandon' for both running furniture and ordinary text.
    # Only repeated text at the same page position identifies running furniture.
    running = Counter()
    for _, _, records in pages:
        running.update({
            _line_position_key(line) for line in records if line.layout_label == 'abandon'
        })
    entries = []
    entry = None
    for page_number, width, records in pages:
        meaningful = [
            line for line in records
            if not _noise(line)
            and not (line.layout_label == 'abandon' and running[_line_position_key(line)] > 1)
        ]
        two_columns = _has_two_columns(meaningful, width)
        entry_margins = {}
        for index, line in enumerate(_reading_order(meaningful, width)):
            normalized = _normalize(line.unicode)
            if normalized in REFERENCE_HEADINGS:
                if context.active and page_number != context.heading_page and index == 0:
                    continue  # Running heading on a continuation page.
                context.active = True
                context.heading_page = page_number
                context.style = None
                context.next_fragment_id = None
                entry = None
                entry_margins.clear()
                continue
            if not context.active:
                continue
            column = int(two_columns and line.bounds[0] >= width * .45)
            candidate = _entry_style(line.unicode)
            margin = entry_margins.get(column)
            starts_entry = candidate is not None and (context.style is None or candidate == context.style)
            # Wrapped entries use hanging indents. A continuation starting
            # with a year or a name can otherwise look like another entry.
            starts_entry = starts_entry and (margin is None or line.bounds[0] <= margin + 3)
            if (
                (line.layout_label in HEADING_LABELS and normalized == 'introduction')
                or (not starts_entry and _ends_reference_list(
                    line, normalized, index == 0 and page_number != context.heading_page,
                ))
            ):
                context.active = False
                context.next_fragment_id = None
                continue
            if starts_entry:
                context.style = candidate
                entry_margins[column] = line.bounds[0]
                context.entry_id += 1
                context.next_fragment_id = 0
                entry = None
            if context.next_fragment_id is None:
                continue
            if entry is None:
                entry = []
                entries.append(entry)
            if not entry or (entry[-1].page, entry[-1].column) != (page_number, column):
                entry.append(_ReferenceFragment(
                    context.entry_id, context.next_fragment_id, page_number, column, [],
                ))
                context.next_fragment_id += 1
            entry[-1].lines.append(line)
    return entries


def _avoid_reference_splits(config, points, page_limit):
    """Move page-count cuts off detectable continuations within the page cap."""
    import pymupdf
    from babeldoc.format.pdf.split_manager import SplitPoint

    context = _ReferenceContext()
    continuations = set()
    last_fragment_page = None
    with pymupdf.open(config.input_file) as pdf:
        for page in pdf:
            config.raise_if_cancelled()
            try:
                records = _records(page, None)
            except (RuntimeError, ValueError):
                # Let the normal PDF preparation handle a damaged page.
                logger.debug('Skipping bibliography split planning for unreadable text', exc_info=True)
                return points
            entries = _group_entries([(page.number, page.cropbox.width, records)], context)
            if not entries:
                continue
            if entries[0][0].fragment_id > 0 and last_fragment_page is not None:
                continuations.update(range(last_fragment_page + 1, page.number + 1))
            last_fragment_page = page.number
    if not continuations:
        return points

    planned = []
    start = points[0].start_page
    end = points[-1].end_page + 1
    while start < end:
        limit = min(start + page_limit, end)
        cut = limit
        while cut > start and cut in continuations:
            cut -= 1
        if cut == start:
            # A single citation may itself exceed the requested part limit.
            cut = limit
        planned.append(SplitPoint(start_page=start, end_page=cut - 1))
        start = cut
    return planned


class ReferenceLayoutModel:
    def __init__(self, model):
        self.model = model
        self.entry_count = 0
        self.fragment_count = 0
        self._split_context = None

    def __getattr__(self, name):
        return getattr(self.model, name)

    @property
    def font_mapper(self):
        return self.model.font_mapper

    @font_mapper.setter
    def font_mapper(self, value):
        self.model.font_mapper = value

    def handle_document(self, pages, mupdf_doc, translate_config, save_debug_image):
        predictions = list(self.model.handle_document(pages, mupdf_doc, translate_config, save_debug_image))
        records = []
        for page, result in sorted(predictions, key=lambda item: item[0].page_number):
            if translate_config is not None:
                translate_config.raise_if_cancelled()
            native = mupdf_doc[page.page_number]
            records.append((page.page_number, native.cropbox.width, _records(native, result)))
        # The split loop uses this same model serially. Its page numbers are
        # local to each part, so a previous heading is always on an earlier page.
        split_context = self._split_context
        context = _ReferenceContext() if split_context is None else replace(split_context, heading_page=None)
        previous_entries = context.entry_id
        entries = _group_entries(records, context)
        fragments_by_page = defaultdict(list)
        for fragments in entries:
            for fragment in fragments:
                label = f'reference_entry:{fragment.entry_id}:{fragment.fragment_id}'
                fragments_by_page[fragment.page].append((label, fragment.bounds))
        for page, original in predictions:
            selected = fragments_by_page[page.page_number]
            if not selected:
                yield page, original
                continue
            import numpy as np
            result = copy.copy(original)
            result.names = dict(original.names) if isinstance(original.names, dict) else dict(enumerate(original.names))
            result.boxes = list(original.boxes)
            first_class_id = max(result.names, default=-1) + 1
            for offset, (label, bounds) in enumerate(selected):
                class_id = first_class_id + offset
                result.names[class_id] = label
                result.boxes.append(SimpleNamespace(xyxy=bounds, conf=np.float64(1.0), cls=class_id))
            yield page, result
        if split_context is not None:
            self._split_context = context
        new_entries = context.entry_id - previous_entries
        self.entry_count += new_entries
        self.fragment_count += sum(map(len, entries))
        logger.info('References: grouped %s entries for translation', new_entries)


class _ReferenceSplitStrategy:
    def __init__(self, strategy, layout_model):
        self.strategy = strategy
        self.layout_model = layout_model

    def determine_split_points(self, config):
        from babeldoc.format.pdf.split_manager import PageCountStrategy

        self.layout_model._split_context = None
        points = self.strategy.determine_split_points(config)
        if len(points) > 1:
            if type(self.strategy) is PageCountStrategy:
                points = _avoid_reference_splits(config, points, self.strategy.max_pages_per_part)
            self.layout_model._split_context = _ReferenceContext()
        return points


def reference_layout_supported():
    """Unpatched engines cannot interpret the reference entry layout labels."""
    try:
        from babeldoc import _rust_il
    except ImportError:
        return False
    return getattr(_rust_il, 'REFERENCE_ENTRY_LAYOUT', False) is True


def install_reference_layout_policy():
    from pdf2zh_next import high_level
    from babeldoc import rust_layout_service
    native_needs_characters = rust_layout_service.needs_characters

    def needs_characters(model):
        if isinstance(model, ReferenceLayoutModel):
            model = model.model
        return native_needs_characters(model)

    native = high_level.create_babeldoc_config
    def create_config(*args, **kwargs):
        config = native(*args, **kwargs)
        config.doc_layout_model = ReferenceLayoutModel(config.doc_layout_model)
        strategy = getattr(config, 'split_strategy', None)
        if strategy is not None and not getattr(config, 'only_parse_generate_pdf', False):
            config.split_strategy = _ReferenceSplitStrategy(strategy, config.doc_layout_model)
        return config
    high_level.create_babeldoc_config = create_config
    rust_layout_service.needs_characters = needs_characters
    def restore():
        high_level.create_babeldoc_config = native
        rust_layout_service.needs_characters = native_needs_characters
    return restore
