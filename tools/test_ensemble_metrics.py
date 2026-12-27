"""Exercise the recorder only in temporary state directories."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name('ensemble-metrics.py').resolve()


@unittest.skipUnless(sys.platform == "linux", "Requires Linux /proc")
class TestMetrics(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.env = dict(os.environ, XDG_STATE_HOME=tmp.name)
        self.folder = Path(tmp.name) / "copse/metrics/check"
        self.data = self.folder / "samples.jsonl"

    def cli(self, action, *options, fail=False, name="check"):
        process = subprocess.run([sys.executable, str(SCRIPT), action, name, *options],
                                 env=self.env, capture_output=True, text=True, timeout=8)
        if fail:
            self.assertNotEqual(process.returncode, 0)
        else:
            self.assertEqual(process.returncode, 0, process.stderr)
            return json.loads(process.stdout)

    def wait(self, condition, timeout=4):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            result = self.cli("status")
            if condition(result):
                return result
            time.sleep(0.08)
        self.fail(f"Timed out: {result}")

    def test_detached_lock_and_stop(self):
        self.cli("start", "--seconds", "12", "--interval", "1")
        self.addCleanup(self.cli, "stop")
        self.cli("start", fail=True)
        self.cli("resume", fail=True)
        result = self.wait(lambda r: r["samples"] >= 2)
        self.assertEqual(result["state"], "running")
        self.assertEqual(result["scope"], "whole_host")
        self.assertEqual(result["gpu_samples"], 0)
        self.assertIsNone(result["gpu_idle_sample_pct"])
        self.assertGreater(result["ram_peak_mib"], 0)
        self.assertGreaterEqual(result["cpu_samples"], 1)
        self.assertEqual(self.cli("stop")["state"], "stopped")
        self.assertEqual(self.cli("summary")["state"], "stopped")
        self.assertEqual(self.folder.stat().st_mode & 0o077, 0)

    def test_duration(self):
        self.cli("start", "--seconds", "1")
        self.addCleanup(self.cli, "stop")
        result = self.wait(lambda r: r["state"] == "expired")
        self.assertEqual(result["samples"], 1)
        self.assertEqual(result["missing_samples"], 0)
        self.cli("resume", fail=True)

    def test_interrupted_run_preserves_history_and_counts_gaps(self):
        self.folder.mkdir(parents=True, mode=0o700)
        start = time.time() - 9
        config = dict(start=start, end=start + 20, interval=1, gpu=False)
        (self.folder / "config.json").write_text(json.dumps(config))
        history = [dict(utc_s=start+i, slot=i, gpu_max_pct=usage)
                   for i, usage in enumerate((10, None, 0))]
        original = "".join(json.dumps(r)+"\n" for r in history) + '{"utc_s":'
        self.data.write_text(original)
        summary = self.cli("summary")
        self.assertEqual(summary["state"], "interrupted")
        self.assertEqual(summary["gpu_idle_sample_pct"], 50)
        self.assertEqual(summary["gpu_samples"], 2)
        self.assertGreater(summary["missing_samples"], 0)
        report = runpy.run_path(str(SCRIPT))["report"]
        self.assertEqual(report(self.folder, config, True)["state"], "stale")
        self.cli("resume")
        self.addCleanup(self.cli, "stop")
        result = self.wait(lambda r: r["samples"] >= 4)
        self.assertEqual(result["deadline_utc_s"], config["end"])
        self.assertTrue(self.data.read_text().startswith(original))
        self.assertGreater(result["missing_samples"], 0)

    def test_failed_gpu_reads_are_unknown(self):
        graphics = runpy.run_path(str(SCRIPT))["graphics"]
        with patch("subprocess.check_output", side_effect=FileNotFoundError):
            self.assertEqual(graphics(1), (None, None))
        with patch("subprocess.check_output", return_value="N/A, 234\n"):
            self.assertEqual(graphics(1), (None, None))
        with patch("subprocess.check_output", return_value="0, 2\n13, 5\n"):
            self.assertEqual(graphics(1), (13, 7))

    def test_rejects_unsafe_paths_and_bounds(self):
        self.cli("start", name="../oops", fail=True)
        self.cli("start", "--interval", "0", fail=True)
        self.cli("start", "--seconds", "90000", fail=True)
        self.assertFalse(self.folder.exists())


if __name__ == "__main__":
    unittest.main()
