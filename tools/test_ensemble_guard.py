"""Exercise real Git batches without modifying the user's repository."""
import json
import os
from pathlib import Path
import resource
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("ensemble-guard.py").resolve()


class HandoffTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name) / "fixture"
        self.work.mkdir()
        self.plan = self.work.parent / "plan.json"
        self.receipt = self.work / ".git/copse-integration.lock"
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
    def test_mixed_output_folder_keeps_tracked_inputs_only(self):
        paths = ["dist", "pkg/.build", "dist/subfolder"]
        for folder in paths:
            path = self.work / folder
            path.mkdir(parents=True)
            (path / ".gitkeep").touch()
            (path / "source").write_text("current")
        self.git("add", ".")
        self.git("commit", "-qm", "Tracked sources below output directories")
        (self.work / ".gitignore").write_text("dist/*\npkg/.build/*\n")
        digest = self.guard("snapshot")
        for folder in paths:
            path = self.work / folder
            (path / "ignored").mkdir()
            for name in ["old test.js", "ignored/other.js"]:
                (path / name).write_text("old")
        self.assertEqual(digest, self.guard("snapshot"))
        for folder in paths:
            self.guard("verify", digest, "--", "test", "-f", folder + "/.gitkeep")
            self.guard("verify", digest, "--", "grep", "current", folder + "/source")
            for name in ["old test.js", "ignored/other.js"]:
                self.guard("verify", digest, "--", "test", "-e", folder + "/" + name, ok=False)
                self.assertEqual((self.work / folder / name).read_text(), "old")

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_diagnostics_appear_before_the_verification_marker(self):
        digest = self.guard("snapshot")
        result = self.guard("verify", digest, "--", "sh", "-c", "echo warning >&2")
        self.assertEqual(result.splitlines(), ["warning", "Verified snapshot " + digest])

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
        (self.work / ".gitignore").write_text(".build/\ndist/\nnode_modules/\n")
        self.git("add", ".gitignore")
        self.git("commit", "-qm", "Ignore upstream build products")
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
        (build / "apps/web/dist").mkdir(parents=True)
        (build / "apps/web/dist/old.js").write_text("old")
        (build / "node_modules/pkg/dist").mkdir(parents=True)
        (build / "node_modules/pkg/dist/lib.js").write_text("dependency")
        self.guard("verify", digest, "--", "test", "-f", src + "/apps/web/dist/old.js", ok=False)
        self.guard("verify", digest, "--", "test", "-f", src + "/node_modules/pkg/dist/lib.js")
        self.assertEqual((build / "apps/web/dist/old.js").read_text(), "old")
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

    def test_full_revert_does_not_make_old_worker_commit_new_again(self):
        self.parts = self.parts[:1]
        self.branches()
        first = self.parts[0]["commit"]
        self.git("switch", "-q", "One")
        self.git("revert", "--no-edit", first)
        undo = self.git("rev-parse", "HEAD")
        self.file.write_text("replacement")
        self.git("commit", "-qam", "Use replacement")
        next_tip = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "integration")
        for tip, allowed in [(first, True), (undo, True), (first, False), (next_tip, True)]:
            self.parts[0]["commit"] = tip
            self.save()
            self.guard("integrate", self.plan, ok=allowed)
            if tip == undo or not allowed:
                self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(self.file.read_text(), "replacement")

    def test_late_delivery_after_two_reverted_plans(self):
        self.branches()
        for part in self.parts:
            self.git("switch", "-q", part["owner"])
            self.git("revert", "--no-edit", part["commit"])
        self.git("switch", "-q", "integration")
        first = self.plan
        writers = self.parts
        for part in writers:
            self.plan = first.with_name(part["owner"] + ".json")
            self.parts = [part]
            self.save()
            self.guard("integrate", self.plan)
            if part["owner"] == "One":
                stale = self.plan.read_text()
            part["commit"] = self.git("rev-parse", part["owner"])
            self.save()
            self.guard("integrate", self.plan)
            self.assertEqual(self.git("status", "--porcelain"), "")
            if part["owner"] == "One":
                # Migrate an unversioned receipt from before per-plan history.
                lock = self.work / ".git/copse-integration.lock"
                saved = json.loads(lock.read_text())
                saved.pop("history", None)
                lock.write_text(json.dumps(saved))
        late = first.with_name("One.json")
        late.write_text(stale)
        self.guard("integrate", late, ok=False)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_same_stat_local_change_survives_initial_and_incremental_batches(self):
        self.parts = self.parts[:1]
        self.branches()
        self.git("switch", "-q", "One")
        self.file.write_text("fixed\n")
        self.git("commit", "-qam", "Refine")
        self.git("switch", "-q", "integration")
        self.git("config", "core.trustctime", "false")
        for replacement, result in [("LOCAL!", "new\n"), ("MINE", "fixed\n")]:
            before = self.file.read_bytes()
            initial = self.git("write-tree")
            stamp = (1680000000, 1680000000)
            os.utime(self.file, stamp)
            self.git("update-index", "--refresh")
            self.file.write_text(replacement)
            os.utime(self.file, stamp)
            self.assertNotEqual(self.git("rev-parse", ":a"), self.git("hash-object", "a"))
            self.guard("integrate", self.plan, ok=False)
            self.assertEqual(self.file.read_text(), replacement)
            self.assertEqual(self.git("write-tree"), initial)
            self.file.write_bytes(before)
            self.guard("integrate", self.plan)
            self.assertEqual(self.file.read_text(), result)
            self.parts[0]["commit"] = self.git("rev-parse", "One")
            self.save()

    def test_content_check_respects_worktree_filters_and_line_endings(self):
        (self.work / ".gitattributes").write_text("a text eol=crlf filter=marks\n")
        self.git("config", "filter.marks.clean", "sed 's/^display //g'")
        self.git("config", "filter.marks.smudge", "sed 's/^/display /g'")
        self.git("add", ".gitattributes")
        self.git("commit", "-qm", "Normalize working copy")
        self.base = self.git("rev-parse", "HEAD")
        self.parts = self.parts[:1]
        self.branches()
        self.assertEqual(self.file.read_bytes(), b"display start\r\n")
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("show", ":a"), "new")
        self.assertEqual(self.file.read_bytes(), b"display new\r\n")

    def test_checkout_obeys_new_attributes_and_round_trips_through_clean(self):
        attrs = self.work / ".gitattributes"
        attrs.write_text("a text eol=lf\n")
        self.git("add", ".gitattributes")
        self.git("commit", "-qm", "Initial policy")
        self.base = self.git("rev-parse", "HEAD")
        self.git("config", "filter.marks.clean", "sed 's/^display //g'")
        self.git("config", "filter.marks.smudge", "sed 's/^/display /g'")
        self.parts = []
        for branch, path, content in [("Policy", attrs, "a text eol=crlf filter=marks\n"),
                                      ("Content", self.file, "fixed\n")]:
            self.git("switch", "-qc", branch, self.base)
            path.write_text(content)
            self.git("commit", "-qam", "Update " + branch)
            self.parts.append(dict(owner=branch, files=[path.name], commit=self.git("rev-parse", "HEAD")))
            path.write_text("a text eol=lf\n" if path == attrs else "updated\n")
            self.git("commit", "-qam", "Revise " + branch)
        self.git("switch", "-q", "integration")
        self.save()
        self.guard("integrate", self.plan)
        self.assertEqual(self.file.read_bytes(), b"display fixed\r\n")
        self.assertEqual(self.git("rev-parse", ":a"), self.git("hash-object", "a"))
        self.assertEqual(self.git("show", ":a"), "fixed")
        self.assertEqual(self.git("diff"), "")
        for part in self.parts:
            part["commit"] = self.git("rev-parse", part["owner"])
        self.save()
        self.guard("integrate", self.plan)
        self.assertEqual(self.file.read_bytes(), b"updated\n")
        self.assertEqual(self.git("rev-parse", ":a"), self.git("hash-object", "a"))

    def test_restore_conflict_does_not_strand_another_writers_original(self):
        self.check_directory_conflict(symlink=False)

    def test_restore_never_follows_a_replacement_symlink(self):
        self.check_directory_conflict(symlink=True)

    def check_directory_conflict(self, *, symlink):
        outside = self.work.parent / "neighbor"
        outside.mkdir()
        folder = self.work / "src"
        nested = folder / "lib/b"
        nested.parent.mkdir(parents=True)
        nested.write_text("component\n")
        self.git("add", "src/lib/b")
        self.git("commit", "-qm", "Initial layout")
        self.base = self.git("rev-parse", "HEAD")
        self.git("switch", "-qc", "One")
        self.file.write_text("changed\n")
        self.git("commit", "-qam", "First part")
        self.git("switch", "-qc", "Two", self.base)
        self.git("rm", "-q", "src/lib/b")
        folder.write_text("new layout\n")
        self.git("add", "src")
        self.git("commit", "-qm", "Second part")
        self.git("switch", "-q", "integration")
        self.parts = [dict(owner="One", files=["a"], commit=self.git("rev-parse", "One")),
                      dict(owner="Two", files=["src", "src/lib/b"], commit=self.git("rev-parse", "Two"))]
        self.save()
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]

        def interrupt(*args, **kwargs):
            if args[:2] == ("update-index", "--refresh") and kwargs.get("env"):
                self.assertTrue(folder.is_file())
                if symlink:
                    folder.unlink()
                    folder.symlink_to(outside, target_is_directory=True)
                else:
                    folder.write_text("local edit\n")
                raise OSError("interrupted update")
            return git(*args, **kwargs)

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch.dict(
            guard["check_batch"].__globals__, git=interrupt
        ), patch("sys.stderr") as err:
            with self.assertRaisesRegex(OSError, "interrupted update"):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
        self.assertEqual(self.file.read_text(), "start\n")
        if symlink:
            self.assertEqual(folder.readlink(), outside)
            self.assertEqual(list(outside.iterdir()), [])
        else:
            self.assertEqual(folder.read_text(), "local edit\n")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.assertFalse(self.receipt.exists())
        backups = list((self.work / ".git").glob("copse-recovery-*/*"))
        self.assertEqual([f.read_text() for f in backups], ["component\n"])
        self.assertIn("src/lib/b", str(err.write.call_args_list))
        self.assertIn(str(backups[0]), str(err.write.call_args_list))

    def test_short_receipt_write_fails_before_publication(self):
        self.parts = self.parts[:1]
        self.branches()
        initial = self.git("write-tree")

        def limit_writes():
            resource.setrlimit(resource.RLIMIT_FSIZE, (165, 165))

        failure = subprocess.run([sys.executable, "-I", SCRIPT, "integrate", self.plan],
                                 cwd=self.work, env=self.env, capture_output=True,
                                 preexec_fn=limit_writes, timeout=12)
        self.assertNotEqual(failure.returncode, 0)
        self.assertEqual(self.git("write-tree"), initial)
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.receipt.with_suffix(".pending").exists())
        self.guard("integrate", self.plan)
        self.assertEqual(self.file.read_text(), "new\n")
        self.assertEqual(json.loads(self.receipt.read_bytes())["tree"], self.git("write-tree"))

    def test_failed_history_rename_recovers_tips_for_the_next_update(self):
        self.prepare_updates()
        prior = self.receipt.read_bytes()
        guard = runpy.run_path(str(SCRIPT))
        replace = os.replace

        def fail_receipt(source, destination):
            if Path(destination) == self.receipt:
                raise OSError("receipt rename failed")
            replace(source, destination)

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch("os.replace", side_effect=fail_receipt):
            with self.assertRaisesRegex(OSError, "receipt rename failed"):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
        self.assertEqual(self.receipt.read_bytes(), prior)
        self.assertEqual(self.git("show", ":a"), "fixed")
        pending = self.receipt.with_suffix(".pending")
        prepared = pending.read_bytes()
        self.assertEqual(json.loads(prepared)["tree"], self.git("write-tree"))
        # A foreign staged tree cannot decide which side of the rename we reached.
        self.file.write_text("other\n")
        self.git("add", "a")
        self.guard("integrate", self.plan, ok=False)
        self.assertEqual(pending.read_bytes(), prepared)
        self.assertEqual(self.receipt.read_bytes(), prior)
        self.assertEqual(self.git("show", ":a"), "other")
        self.file.write_text("fixed\n")
        self.git("add", "a")
        self.parts[1]["commit"] = self.git("rev-parse", "Two")
        self.save()
        self.guard("integrate", self.plan)
        self.assertFalse(pending.exists())
        self.assertEqual(self.git("show", ":b"), "fixed")
        self.guard("integrate", self.plan, ok=False)

    def test_pending_write_before_index_replace_preserves_previous_receipt(self):
        self.prepare_updates()
        prior = self.receipt.read_bytes()
        guard = runpy.run_path(str(SCRIPT))
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch("os.fsync", side_effect=OSError("full")):
            with self.assertRaisesRegex(OSError, "full"):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
        self.assertEqual(self.receipt.read_bytes(), prior)
        self.assertEqual(self.git("show", ":a"), "new")
        self.assertEqual(self.file.read_text(), "new\n")
        self.assertFalse(list(self.receipt.parent.glob("copse-receipt-*")))
        pending = self.receipt.with_suffix(".pending")
        self.assertFalse(pending.exists())
        # Reopen over a complete journal left before any files moved.
        pending.write_text(json.dumps(dict(previous=self.git("write-tree"), tree=self.base)))
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("show", ":a"), "fixed")
        self.assertFalse(pending.exists())

    def test_refresh_mtime_and_pin_context(self):
        self.file.write_text("one\ntwo\nthree\n")
        self.git("commit", "-qam", "Initial lines")
        self.base = self.git("rev-parse", "HEAD")
        self.git("switch", "-qc", "One")
        self.file.write_text("one\nchanged\nthree\n")
        self.git("commit", "-qam", "Edit middle line")
        self.parts = [dict(owner="One", files=["a"], commit=self.git("rev-parse", "HEAD"))]
        self.git("switch", "-q", "integration")
        self.git("config", "diff.context", "0")
        self.save()
        later = self.file.stat().st_mtime + 15
        os.utime(self.file, (later, later))
        self.guard("integrate", self.plan)
        self.assertEqual(self.file.read_text(), "one\nchanged\nthree\n")

    @unittest.skipIf(os.geteuid() == 0, "root can write through mode bits")
    def test_read_only_second_directory_leaves_first_file_clean(self):
        directory = self.work / "lib"
        directory.mkdir()
        (directory / "src").write_text("old\n")
        self.git("add", "lib/src")
        self.git("commit", "-qm", "Add nested source")
        self.base = self.git("rev-parse", "HEAD")
        self.parts[1]["files"] = ["lib/src"]
        self.branches()
        directory.chmod(0o555)
        try:
            self.guard("integrate", self.plan, ok=False)
            self.assertEqual(self.git("status", "--porcelain"), "")
        finally:
            directory.chmod(0o755)
        self.guard("integrate", self.plan)

    def test_add_race_preserves_even_identical_or_normalized_bytes(self):
        (self.work / ".gitattributes").write_text("b text eol=lf\n")
        self.git("add", ".gitattributes")
        self.git("commit", "-qm", "Normalize text")
        self.base = self.git("rev-parse", "HEAD")
        self.branches()
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]
        new = self.work / "b"
        initial = self.git("write-tree")

        def insert(*args, **kwargs):
            result = git(*args, **kwargs)
            if args[:3] == ("apply", "--index", "--check"):
                new.write_bytes(data)
            return result

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        for data in (b"local\n", b"new\n", b"new\r\n"):
            with self.subTest(data=data), patch.dict(os.environ, self.env, clear=True), patch.dict(
                guard["check_batch"].__globals__, git=insert
            ):
                with self.assertRaises(FileExistsError):
                    guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
                self.assertFalse(self.receipt.exists())
                self.assertEqual(new.read_bytes(), data)
                self.assertEqual(self.file.read_text(), "start\n")
                self.assertEqual(self.git("write-tree"), initial)
                new.unlink()

    def test_missing_hard_link_support_does_not_move_originals(self):
        self.branches()
        guard = runpy.run_path(str(SCRIPT))
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True):
            with patch("os.link", side_effect=OSError("no hard links")):
                with self.assertRaisesRegex(OSError, "no hard links"):
                    guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
            self.assertFalse(self.receipt.exists())
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertFalse(list((self.work / ".git").glob("copse-recovery-*")))

    def test_concurrent_recreation_blocks_deletion_and_keeps_both_files(self):
        self.git("switch", "-qc", "Delete")
        self.git("rm", "-q", "a")
        self.git("commit", "-qm", "Remove component")
        self.parts = [dict(owner="Delete", files=["a"], commit=self.git("rev-parse", "HEAD"))]
        self.save()
        self.git("switch", "-q", "integration")
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]

        def recreate(*args, **kwargs):
            if args[:2] == ("update-index", "--refresh") and kwargs.get("env"):
                self.assertFalse(self.file.exists())
                self.file.write_text("new writer\n")
            return git(*args, **kwargs)

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch.dict(
            guard["check_batch"].__globals__, git=recreate
        ), patch("sys.stderr") as err:
            with self.assertRaisesRegex(ValueError, "concurrent modification"):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
            self.assertFalse(self.receipt.exists())
            self.assertIn("copse-recovery-", str(err.write.call_args_list))
        self.assertEqual(self.file.read_text(), "new writer\n")
        backups = list((self.work / ".git").glob("copse-recovery-*/*"))
        self.assertEqual([f.read_text() for f in backups], ["start\n"])
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_file_directory_transitions_and_index_failure(self):
        self.git("switch", "-qc", "One")
        self.git("rm", "-q", "a")
        self.file.mkdir()
        nested = self.file / "b"
        nested.write_text("result\n")
        nested.chmod(0o755)
        (self.file / "link").symlink_to("b")
        self.git("add", "a")
        self.git("commit", "-qm", "Replace a with directory")
        first = self.git("rev-parse", "HEAD")
        self.git("revert", "--no-edit", first)
        revert = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "integration")
        guard = runpy.run_path(str(SCRIPT))
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True):
            for tip in (first, revert):
                initial = self.git("write-tree")
                self.parts = [dict(owner="One", files=["a", "a/b", "a/link"], commit=tip)]
                self.save()
                plan = guard["read_plan"](self.plan)
                saved = self.receipt.read_bytes() if self.receipt.exists() else None
                replace = os.replace

                def fail_index(source, destination):
                    if Path(destination) == self.work / ".git/index":
                        raise OSError("cannot publish index")
                    replace(source, destination)

                with patch("os.replace", side_effect=fail_index):
                    with self.assertRaisesRegex(OSError, "cannot publish index"):
                        guard["check_batch"](plan, self.receipt, self.plan)
                self.assertEqual(self.receipt.read_bytes() if self.receipt.exists() else None, saved)
                self.assertFalse(self.receipt.with_suffix(".pending").exists())
                self.assertEqual(self.git("write-tree"), initial)
                self.assertEqual(self.git("diff"), "")
                self.assertFalse((self.work / ".git/index.lock").exists())
                guard["check_batch"](plan, self.receipt, self.plan)
                self.assertEqual(self.git("write-tree"), self.git("rev-parse", tip + "^{tree}"))
                if tip == first:
                    self.assertTrue(os.access(nested, os.X_OK))
                    self.assertEqual(os.readlink(self.file / "link"), "b")
                else:
                    self.assertEqual(self.file.read_text(), "start\n")

    def test_failed_apply_restores_only_candidate_content(self):
        self.branches()
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]

        def fail(*args, **kwargs):
            if args[:2] == ("update-index", "--refresh") and kwargs.get("env"):
                self.assertEqual(self.file.read_text(), "new\n")
                (self.work / "b").write_text("concurrent edit\n")
                raise subprocess.CalledProcessError(1, "git apply")
            return git(*args, **kwargs)

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch.dict(
            guard["check_batch"].__globals__, git=fail
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
            self.assertFalse(self.receipt.exists())
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertEqual((self.work / "b").read_text(), "concurrent edit\n")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_patch_ignores_user_prefix_and_whitespace_settings(self):
        (self.work / "src").mkdir()
        nested = self.work / "src/a"
        nested.write_bytes(self.file.read_bytes())
        self.git("add", "src/a")
        self.git("commit", "-qm", "Start nested file")
        self.base = self.git("rev-parse", "HEAD")
        self.git("switch", "-qc", "writer")
        nested.write_bytes(b"new  \n")
        self.git("commit", "-qam", "Update nested file")
        tip = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "integration")
        self.git("config", "diff.noprefix", "true")
        self.git("config", "apply.whitespace", "fix")
        self.parts = [{"owner": "writer", "files": ["src/a"], "commit": tip}]
        self.save()
        self.guard("integrate", self.plan)
        self.assertEqual(self.git("write-tree"), self.git("rev-parse", tip+"^{tree}"))
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertEqual(nested.read_bytes(), b"new  \n")

    def test_partial_apply_restores_deleted_and_new_paths(self):
        self.git("switch", "-qc", "One")
        self.git("rm", "-q", "a")
        new = self.work / "b"
        new.write_text("added")
        self.git("add", "b")
        self.git("commit", "-qm", "Replace file")
        self.parts = [dict(owner="One", files=["a", "b"], commit=self.git("rev-parse", "HEAD"))]
        self.save()
        self.git("switch", "-q", "integration")
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]

        def fail(*args, **kwargs):
            if args[:2] == ("update-index", "--refresh") and kwargs.get("env"):
                self.assertFalse(self.file.exists())
                self.assertEqual(new.read_text(), "added")
                raise subprocess.CalledProcessError(1, "git apply")
            return git(*args, **kwargs)

        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch.dict(
            guard["check_batch"].__globals__, git=fail
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertFalse(new.exists())
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_wrong_patch_bytes_rejected_before_staging(self):
        self.branches()
        guard = runpy.run_path(str(SCRIPT))
        git = guard["git"]

        def corrupt(*args, **kwargs):
            result = git(*args, **kwargs)
            return result.replace(b"+new\n", b"+wrong\n") if "--binary" in args else result

        old = Path.cwd()
        self.addCleanup(os.chdir, old)
        os.chdir(self.work)
        with patch.dict(os.environ, self.env, clear=True), patch.dict(
            guard["check_batch"].__globals__, git=corrupt
        ):
            with self.assertRaisesRegex(ValueError, "candidate"):
                guard["check_batch"](guard["read_plan"](self.plan), self.receipt, self.plan)
            self.assertFalse(self.receipt.exists())
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(self.file.read_text(), "start\n")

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
