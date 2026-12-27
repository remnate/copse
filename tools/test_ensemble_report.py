"""Verify that a PDF never presents a provisional peak as final."""
from pathlib import Path
import importlib.util
import runpy
import unittest


@unittest.skipUnless(importlib.util.find_spec("cairo"), "PDF renderer requires pycairo")
class ReportTests(unittest.TestCase):
    def setUp(self):
        self.report = runpy.run_path(str(Path(__file__).with_name("ensemble-report.py")))
        self.start = "2026-01-01T00:00:00Z"
        self.end = "2026-01-01T00:00:05Z"
        self.closed = dict(intervals=[[self.start, self.end]], end=self.end, turns=1)

    def test_export_in_progress_and_missing_history(self):
        timing = self.report["timing"]
        for change in (dict(end=None), dict(intervalsComplete=False), dict(historyIncomplete=True),
                       dict(turns=2), dict(status="В работе")):
            with self.subTest(change=change):
                spans, complete = timing({**self.closed, **change})
                self.assertEqual(len(spans), 1)
                self.assertFalse(complete)

    def test_closed_runs_keep_their_peak(self):
        timing = self.report["timing"]
        self.assertEqual(self.report["observed"]([timing(self.closed)] * 2), (2, 10))


if __name__ == "__main__":
    unittest.main()
