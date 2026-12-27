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

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_hide_ignored_build_outputs_but_keep_dependencies(self):
        (self.work / ".gitignore").write_text(".build/\ndist/\nnode_modules/\n")
        for name in (".build", "dist", "node_modules"):
            (self.work / name).mkdir()
            (self.work / name / "old").write_text("ignored")
        digest = self.guard("snapshot")
        self.guard("verify", digest, "--", "test", "-e", "node_modules/old")
        for name in (".build", "dist"):
            self.guard("verify", digest, "--", "test", "-e", f"{name}/old", ok=False)
            self.assertEqual((self.work / name / "old").read_text(), "ignored")

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_copse_cache_matches_base_overlay_and_patch(self):
        (self.work / ".gitignore").write_text(".build/\n")
        (self.work / "UPSTREAM_VERSION").write_text("1.2.3\n")
        (self.work / "overlay").mkdir()
        (self.work / "overlay/test.ts").write_text("current")
        (self.work / "patches").mkdir()
        (self.work / "patches/hooks.patch").write_text(
            "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-start\n+patched\n")
        self.git("tag", "v1.2.3")
        src = ".build/t3code-1.2.3"
        self.git("clone", "-q", "--no-local", ".", src)
        build = self.work / src
        (build / "a").write_text("patched\n")
        (build / "test.ts").write_text("current")
        digest = self.guard("snapshot")
        original_index = (build / ".git/index").read_bytes()
        self.guard("verify", digest, "--", "grep", "current", src + "/test.ts")
        for name, bad in [("test.ts", "old"), ("a", "old"), ("extra.ts", "obsolete")]:
            file = build / name
            saved = file.read_bytes() if file.exists() else None
            file.write_text(bad)
            self.guard("verify", digest, "--", "true", ok=False)
            if saved is None:
                file.unlink()
            else:
                file.write_bytes(saved)
        self.assertEqual((build / ".git/index").read_bytes(), original_index)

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

    def test_researcher_reads_shared_files_without_a_commit(self):
        self.branches()
        self.parts[0]["role"] = "writing"
        self.parts[1] = {"owner": "Reader", "role": "read-only", "files": ["a"]}
        self.save()
        self.guard("plan", self.plan)
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "a")
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)

    def test_legacy_empty_assignment_is_an_observer(self):
        self.branches()
        self.parts[1] = {"owner": "Reader", "files": [], "fixes": []}
        self.save()
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "a")

    def test_invalid_roles_cannot_supply_changes(self):
        for bad in [{"role": "typo"}, {"role": "read-only", "commit": self.base},
                    {"role": "read-only", "fixes": ["door"]}]:
            self.parts = [{"owner": "Research", **bad}]
            self.save()
            self.guard("plan", self.plan, ok=False)
        self.parts = [{"owner": "Research", "role": "read-only"}]
        self.save()
        self.guard("plan", self.plan)
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def prepare_updates(self):
        self.branches()
        initial = [part["commit"] for part in self.parts]
        for part in self.parts:
            self.git("switch", "-q", part["owner"])
            (self.work / part["files"][0]).write_text("fixed\n")
            self.git("commit", "-qam", "Refine the result")
        self.git("switch", "-q", "integration")
        self.guard("integrate", self.plan)
        self.parts[0]["commit"] = self.git("rev-parse", "One")
        self.save()
        return initial

    def test_incremental_fix_without_reset_or_lead_commit(self):
        old = self.prepare_updates()
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("show", ":a"), "fixed")
        self.assertEqual(self.git("show", ":b"), "new")
        self.parts[1]["commit"] = self.git("rev-parse", "Two")
        self.save()
        self.guard("integrate", self.plan)
        tree = self.git("write-tree")
        self.assertEqual(self.git("show", ":b"), "fixed")
        self.guard("integrate", self.plan, ok=False)
        self.parts[0]["commit"] = old[0]
        self.save()
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("write-tree"), tree)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.git("diff"), "")

    def test_preserve_foreign_edits_and_reject_different_plan(self):
        self.prepare_updates()
        other = self.plan.with_name("other.json")
        other.write_bytes(self.plan.read_bytes())
        self.guard("integrate", other, ok=False)
        self.file.write_text("mine")
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("show", ":a"), "new")
        self.assertEqual(self.file.read_text(), "mine")
        self.git("add", "a")
        tree = self.git("write-tree")
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("write-tree"), tree)
        self.assertEqual(self.file.read_text(), "mine")

    def test_bad_second_tip_does_not_stage_first_fix(self):
        self.prepare_updates()
        tree = self.git("write-tree")
        self.parts[1]["commit"] = self.parts[0]["commit"]
        self.save()
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(self.git("write-tree"), tree)
        self.assertEqual(self.file.read_text(), "new\n")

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
