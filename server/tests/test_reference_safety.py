"""Bibliography detection and section boundaries."""

import unittest

from utils.reference_layout import _ReferenceLine, _group_entries


def para(text, label="text"):
    return text, label


def grouped(*pages):
    entries = _group_entries([
        (page, 600, [
            _ReferenceLine(text, label, (50, 20 * i, 300, 20 * i + 10))
            for i, (text, label) in enumerate(lines)
        ])
        for page, lines in enumerate(pages)
    ])
    return [
        ' '.join(line.unicode for fragment in entry for line in fragment.lines)
        for entry in entries
    ]


class ReferenceSafetyTests(unittest.TestCase):
    def test_references_and_links_ends_before_numbered_introduction(self):
        entries = grouped(
            [para("References and links", "title"),
             para("1. Hayes, A beam shaping study,"),
             para("Opt. Express 14(22), 10345–10350 (2006)."),
             para("Optics Express  7506", "abandon")],
            [para("2. Zhu, A second study, Opt. Express 16(21), 16632–16645 (2008)."),
             para("1. Introduction", "title"),
             para("Paragraphs in the body are ordinary prose."),
             para("Optics Express  7507", "abandon")],
        )
        self.assertEqual(entries, [
            "1. Hayes, A beam shaping study, Opt. Express 14(22), 10345–10350 (2006).",
            "2. Zhu, A second study, Opt. Express 16(21), 16632–16645 (2008).",
        ])

    def test_body_section_named_references_with_prose_years(self):
        result = grouped(
            [para("Introduction"), para("This is a research document.")],
            [para("3 References", "heading"),
             para("In 2020, the interface changed for all users."),
             para("After 2022, more systems adopted the method."),
             para("We discuss this change in detail."),
             para("Additional measurements are described below.")],
        )
        self.assertEqual(result, [])

    def test_appendix_same_page_lettered_title_resumes(self):
        result = grouped(
            [para("Introduction"), para("Methods"), para("Results"),
             para("Discussion"), para("Conclusion")],
            [para("References", "heading"),
             para("[1] Chen, Better Systems, 2022"),
             para("[2] Li, New Algorithms, 2023"),
             para("A. Proof of Theorem 1", "heading"),
             para("The proof starts here."),
             para("It continues here.")],
        )
        self.assertEqual(
            result, ["[1] Chen, Better Systems, 2022",
                     "[2] Li, New Algorithms, 2023"],
        )

    def test_appendix_letter_heading_without_period(self):
        result = grouped(
            [para("Intro"), para("Methods"), para("Results"),
             para("Conclusion"), para("One more body paragraph")],
            [para("Bibliography", "heading"),
             para("[1] Research Paper, 2019"),
             para("[2] Research Paper, 2020"),
             para("B Experimental Details", "title"),
             para("Further results follow.")],
        )
        self.assertEqual(len(result), 2)

    def test_appendix_A_on_same_page(self):
        result = grouped(
            [para("Intro"), para("Methods"), para("Results")],
            [para("References", "title"),
             para("[1] Paper, 2021"), para("[2] Paper, 2022"),
             para("Appendix A", "title"),
             para("A new proof")],
        )
        self.assertEqual(len(result), 2)

    def test_references_covering_most_of_the_document_are_grouped(self):
        result = grouped(
            [para("References", "heading"),
             para("[1] One"), para("[2] Two"),
             para("[3] Three"), para("[4] Four"),
             para("[5] Five")],
        )
        self.assertEqual(len(result), 5)

    def test_realistic_author_year_entries_but_not_prose_years(self):
        result = grouped(
            [para("Intro"), para("Main content"), para("Conclusion"),
             para("Acknowledgment")],
            [para("Bibliography", "title"),
             para("Smith, R. (2021) A paper about translation."),
             para("Jones, A. (2023) Improved algorithms."),
             para("Appendix B", "heading"),
             para("Additional data")],
        )
        self.assertEqual(len(result), 2)

    def test_no_reference_heading_leaves_body_unchanged(self):
        self.assertEqual(grouped(
            [para("Our study references other work."), para("[1] One"),
             para("[2] Two")],
        ), [])


if __name__ == "__main__":
    unittest.main()
