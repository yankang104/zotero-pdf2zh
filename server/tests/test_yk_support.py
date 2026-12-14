import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from utils.auto_update import _print_community


class SupportTests(unittest.TestCase):
    def test_packaged_notice_points_to_yk_issues(self):
        notice = Path(__file__).resolve().parents[1] / "notice.json"
        community = json.loads(notice.read_text(encoding="utf-8"))["community"]
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertTrue(_print_community(community))
        message = output.getvalue()
        self.assertIn("https://github.com/yankang104/zotero-pdf2zh/issues", message)
        self.assertIn("脱敏", message)
        self.assertNotIn("入群", message)
        self.assertNotIn("QQ群", message)

    def test_empty_groups_do_not_advertise_a_chat(self):
        output = io.StringIO()
        with redirect_stdout(output):
            _print_community({"qq_groups": [], "docs": "https://example.org/docs"})
        self.assertIn("https://example.org/docs", output.getvalue())
        self.assertNotIn("入群", output.getvalue())
        self.assertNotIn("QQ群", output.getvalue())
