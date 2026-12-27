"""Exercise real Git batches without modifying the user's repository."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("ensemble-guard.py").resolve()


class HandoffTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name) / "fixture"
        self.work.mkdir()
        self.plan = self.work.parent / "plan.json"
        self.env = dict(PATH=os.environ["PATH"], HOME=tmp.name, GIT_CONFIG_NOSYSTEM="1")
        self.git("init", "-q", "-b", "integration")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.file = self.work / "a"
        self.file.write_text("start\n")
        self.git("add", "a")
        self.git("commit", "-qm", "Initial")
        self.base = self.git("rev-parse", "HEAD")
        self.parts = [{"owner": "One", "files": ["a"], "fixes": ["door"]},
                      {"owner": "Two", "files": ["b"], "fixes": ["bench"]}]
        self.save()

    def save(self):
        self.plan.write_text(json.dumps(dict(base=self.base, private=["final scene"], parts=self.parts)))

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.work, env=self.env, text=True).strip()

    def guard(self, *args, ok=True, text=None):
        r = subprocess.run([sys.executable, "-I", SCRIPT, *args], cwd=self.work, text=True,
                           env=self.env, capture_output=True, input=text, timeout=12)
        self.assertEqual(r.returncode == 0, ok, r.stderr)
        return r.stdout.strip()

    def branches(self):
        for part in self.parts:
            self.git("switch", "-qc", part["owner"], self.base)
            name = part["files"][0]
            (self.work / name).write_text("new\n")
            self.git("add", name)
            self.git("commit", "-qm", "Update component")
            part["commit"] = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "integration")
        self.save()

    def test_snapshot_tracks_index_worktree_and_new_files(self):
        before = self.guard("snapshot")
        self.file.write_text("changed\n")
        changed = self.guard("snapshot")
        self.git("add", "a")
        staged = self.guard("snapshot")
        (self.work / "untracked").write_text("new")
        self.assertEqual(len({before, changed, staged, self.guard("snapshot")}), 4)
        self.guard("verify", before, "--", "true", ok=False)

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_verified_check_requires_success(self):
        digest = self.guard("snapshot")
        self.guard("verify", digest, "--", "false", ok=False)
        self.assertIn(digest, self.guard("verify", digest, "--", "grep", "start", "a"))

    def test_conflicting_files_and_fixes_rejected_before_dispatch(self):
        self.guard("plan", self.plan)
        for field in ("files", "fixes", "owner"):
            old = self.parts[1][field]
            self.parts[1][field] = self.parts[0][field]
            self.save()
            self.guard("plan", self.plan, ok=False)
            self.parts[1][field] = old

    def test_titles_are_checked_without_echoing_private_terms(self):
        self.guard("title", self.plan, text="Fix navigation")
        for title in ["Reveal the FINAL  scene", "contact me@example.invalid", "two\nlines"]:
            self.guard("title", self.plan, text=title, ok=False)

    def test_all_or_nothing_and_no_commit(self):
        self.branches()
        self.parts[1]["files"] = ["unrelated"]
        self.save()
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.parts[1]["files"] = ["b"]
        self.save()
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "a\nb")
        self.guard("integrate", self.plan, ok=False)

    def test_no_overwrite_or_stale_base(self):
        self.branches()
        self.file.write_text("mine")
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.file.read_text(), "mine")
        self.git("commit", "-qam", "Local progress")
        self.guard("integrate", self.plan, ok=False)
        self.assertFalse((self.work / "b").exists())


if __name__ == "__main__":
    unittest.main()
