"""Verify ignored output isolation in disposable repositories."""
import os
import shutil
import subprocess
import sys
import unittest

import test_ensemble_guard as guard


@unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
class OutputTests(unittest.TestCase):
    setUp = guard.HandoffTests.setUp
    save = guard.HandoffTests.save
    git = guard.HandoffTests.git
    guard = guard.HandoffTests.guard

    def write(self, name, content):
        file = self.work / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)

    def verify_outputs(self, stale, visible):
        digest = self.guard("snapshot")
        for name in stale:
            self.write(name, "old")
        self.assertEqual(digest, self.guard("snapshot"))
        self.guard("verify", digest, "--", "python3", "-c",
                   "import os, sys\n"
                   "for name in sys.argv[1:]:\n"
                   "    assert not os.path.lexists(name), name", *stale)
        self.guard("verify", digest, "--", "python3", "-c",
                   "import pathlib, sys\n"
                   "for name in sys.argv[1:]:\n"
                   "    assert pathlib.Path(name).read_text() == 'current', name", *visible)
        for name in stale:
            self.assertEqual((self.work / name).read_text(), "old")

    def test_collapsed_ignored_parents_and_mixed_outputs(self):
        self.write(".gitignore", "build/\n")
        tracked = "pkg/build/a/b/dist/src/keep.js"
        self.write(tracked, "current")
        self.git("add", "-f", tracked)
        visible = [tracked, "build/client/config", "build/client/node_modules/p/dist/lib.js",
                   "pkg/build/a/b/dist/node_modules/p/.build/lib.js",
                   "build/client/dist/node_modules/p/dist/lib.js"]
        for name in visible[1:]:
            self.write(name, "current")
        self.verify_outputs(["build/client/dist/app.js", "build/a/b/c/.build/old",
                             "pkg/build/a/b/dist/src/old.js", "pkg/build/other/c/dist/old",
                             "pkg/build/other/c/.build/old"], visible)

    def test_ignored_bytecode_cannot_certify_a_same_size_same_second_edit(self):
        self.write(".gitignore", "__pycache__/\n")
        self.check_cached_source()

    def test_untracked_bytecode_cannot_certify_a_same_size_same_second_edit(self):
        self.check_cached_source()

    def check_cached_source(self):
        self.write("logic.py", "def answer(): return 1\n")
        self.write("test_logic.py", "import logic, unittest\n"
                   "class Test(unittest.TestCase):\n"
                   "    def test_answer(self): self.assertEqual(logic.answer(), 1)\n")
        source = self.work / "logic.py"
        stamp = 1680000000
        os.utime(source, (stamp, stamp))
        self.git("add", ".")
        subprocess.run(["python3", "-I", "-m", "py_compile", "logic.py"],
                       cwd=self.work, env=self.env, check=True, timeout=10)
        cache, = (self.work / "__pycache__").glob("logic.*.pyc")
        original = cache.read_bytes()
        command = ["python3", "-B", "-m", "unittest", "-q"]
        self.guard("verify", self.guard("snapshot"), "--", *command)
        source.write_text("def answer(): return 2\n")
        os.utime(source, (stamp, stamp))
        self.git("add", "logic.py")
        result = self.guard("verify", self.guard("snapshot"), "--", *command, ok=False)
        self.assertIn("AssertionError: 2 != 1", result)
        self.assertNotIn("Verified snapshot", result)
        self.assertEqual(cache.read_bytes(), original)

    def test_untracked_bytecode_is_hidden_but_tracked_inputs_are_visible(self):
        self.write("pkg/__pycache__/tracked.pyc", "tracked")
        self.git("add", "pkg/__pycache__/tracked.pyc")
        for name in ["pkg/__pycache__/stale.pyc", "legacy.pyo", "node_modules/lib/dep.pyc",
                     "pkg/__pycache__/other.txt"]:
            self.write(name, "extra")
        self.guard("verify", self.guard("snapshot"), "--", "sh", "-ec",
                   'test ! -e pkg/__pycache__/stale.pyc; test ! -e legacy.pyo; '
                   'test "$(cat pkg/__pycache__/tracked.pyc)" = tracked; '
                   'test "$(cat node_modules/lib/dep.pyc)" = extra; '
                   'test "$(cat pkg/__pycache__/other.txt)" = extra')
        self.assertEqual((self.work / "pkg/__pycache__/stale.pyc").read_text(), "extra")

    def test_ignored_bytecode_in_mixed_and_collapsed_directories(self):
        self.write(".gitignore", "*.pyc\nbuild/\nnode_modules/\n")
        tracked = "pkg/__pycache__/kept.pyc"
        dependency = "node_modules/p/__pycache__/dep.pyc"
        for name in (tracked, dependency):
            self.write(name, "current")
        self.git("add", "-f", tracked)
        self.verify_outputs(["pkg/__pycache__/old.pyc", "legacy.pyc",
                             "build/legacy.pyc", "build/pkg/__pycache__/old.pyc"],
                            [tracked, dependency])

    def test_ignored_directories_can_be_cleaned_and_rebuilt(self):
        self.write(".gitignore", "dist/\n.build/\n")
        digest = self.guard("snapshot")
        for folder in ("dist", "pkg/.build"):
            stale = folder + "/old/index.js"
            self.write(stale, "old")
            self.assertEqual(digest, self.guard("snapshot"))
            self.guard("verify", digest, "--", "rm", "-rf", folder)
            self.guard("verify", digest, "--", "sh", "-ec",
                       'test ! -e "$1"; mkdir "$1"; echo fresh > "$1/index.js"', "sh", folder)
            self.assertEqual((self.work / stale).read_text(), "old")
            self.assertFalse((self.work / folder / "index.js").exists())

    def test_validated_cache_uses_its_own_ignored_parents(self):
        self.write(".gitignore", ".build/\nbuild/\n")
        self.git("add", ".gitignore")
        self.git("commit", "-qm", "Ignore generated files")
        self.git("tag", "v1.2.3")
        self.write("UPSTREAM_VERSION", "1.2.3\n")
        self.write("overlay/test.ts", "current")
        self.write("patches/hooks.patch",
                   "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-start\n+patched\n")
        cache = ".build/t3code-1.2.3"
        self.git("clone", "-q", "--no-local", ".", cache)
        self.write(cache + "/a", "patched\n")
        self.write(cache + "/test.ts", "current")
        self.write(cache + "/build/pkg/node_modules/lib/dist/input.js", "current")
        self.write(".build/keep", "current")
        self.git("add", "-f", ".build/keep")
        index = self.work / cache / ".git/index"
        before = index.read_bytes()
        self.verify_outputs([cache + "/build/web/dist/app.js", ".build/other/result"],
                            [cache + "/test.ts", cache + "/build/pkg/node_modules/lib/dist/input.js",
                             ".build/keep"])
        self.assertEqual(index.read_bytes(), before)
