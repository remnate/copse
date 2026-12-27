"""Run with python3 tools/test_ensemble_run.py. All fixtures are disposable."""
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().with_name("ensemble-run.py")


class RunnerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.project = self.root / "fixture"
        self.project.mkdir()
        self.tar = self.root / "allow.tar"
        self.source = self.project / "file.txt"
        self.source.write_text("hello")
        self.other = self.root / "private.txt"
        self.other.write_text("outside")

    def invoke(self, *args, code=0, **overrides):
        result = subprocess.run([sys.executable, "-I", SCRIPT, *args],
                                cwd=self.project, capture_output=True, text=True,
                                env={**os.environ, **overrides}, timeout=10)
        self.assertEqual(result.returncode, code, result.stderr)
        return result.stdout

    def test_approved_selection_survives_retries(self):
        (self.project / "src").mkdir()
        (self.project / "src/extra").write_text("extra")
        files = ["file.txt", "src/extra"]
        digest = self.invoke("pack", self.tar, "--", *files)
        original = self.tar.read_bytes()
        self.assertEqual(digest.split()[0], hashlib.sha256(original).hexdigest())
        self.assertEqual(self.tar.stat().st_mode & 0o777, 0o600)
        with tarfile.open(self.tar) as tar:
            self.assertEqual(tar.getnames(), files)
            self.assertEqual(tar.extractfile("file.txt").read(), b"hello")
        (self.project / ".env").write_text("excluded")
        self.assertEqual(self.invoke("pack", self.tar, "--", *reversed(files)), digest)
        self.invoke("pack", self.tar, "--", "file.txt", code=2)
        self.source.write_text("world")
        self.invoke("pack", self.tar, "--", *files, code=2)
        self.assertEqual(self.tar.read_bytes(), original)
        self.tar.unlink()
        self.invoke("pack", "--expect", digest.split()[0], self.tar, "--", *files, code=2)
        self.assertFalse(self.tar.exists())
        self.source.write_text("hello")
        self.invoke("pack", "--expect", digest.split()[0], self.tar, "--", *files)
        self.assertEqual(self.tar.read_bytes(), original)

    def test_no_partial_archives_or_special_paths(self):
        (self.project / "link").symlink_to(self.other)
        (self.project / "parent").symlink_to(self.root)
        (self.project / "alias").hardlink_to(self.other)
        os.mkfifo(self.project / "pipe")
        (self.project / ".git").mkdir()
        for name in [".env.local", ".git/config", "signing.key", "credentials.json"]:
            (self.project / name).write_text("excluded")
        (self.project / "text").write_text(" " * (1024 * 1024 - 520) + "-----BEGIN " + "PRIVATE KEY-----")
        for bad in ["link", "parent/private.txt", "alias", "pipe", "../private.txt",
                    str(self.other), "file.txt", "./file.txt", ".env.local", ".git/config",
                    "text", "signing.key", "credentials.json"]:
            with self.subTest(bad=bad):
                self.invoke("pack", self.tar, "--", "file.txt", bad, code=2)
                self.assertFalse(self.tar.exists())
        self.invoke("pack", self.project / "file.tar", "file.txt", code=2)
        self.tar.symlink_to(self.other)
        self.invoke("pack", self.tar, "file.txt", code=2)
        self.assertEqual(self.other.read_text(), "outside")

    def test_reject_home_as_project(self):
        self.invoke("run", "--", "touch", "unsafe", code=2, HOME=str(self.project))
        self.assertFalse((self.project / "unsafe").exists())

    def test_no_unconfined_fallback(self):
        runner = runpy.run_path(str(SCRIPT))["run"]
        with patch("shutil.which", return_value=None), patch("subprocess.run") as execute:
            with self.assertRaises(ValueError):
                runner(self.project, ["true"])
            execute.assert_not_called()

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_run_does_not_read_stale_python_import_cache(self):
        source = self.project / "sample.py"
        stamp = 1680000000
        source.write_text("value = 1\n")
        os.utime(source, (stamp, stamp))
        subprocess.run(["python3", "-I", "-m", "py_compile", "sample.py"],
                       cwd=self.project, check=True, timeout=10)
        cache, = (self.project / "__pycache__").glob("sample.*.pyc")
        original = cache.read_bytes()
        source.write_text("value = 2\n")
        os.utime(source, (stamp, stamp))
        result = self.invoke("run", "--", "python3", "-B", "-c", "import sample; print(sample.value)")
        self.assertEqual(result.strip(), "2")
        self.assertEqual(cache.read_bytes(), original)

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    @unittest.skipUnless(shutil.which("javac", path=os.defpath) and shutil.which("java", path=os.defpath),
                         "JDK only")
    def test_jdk_compiles_and_runs_without_host_configuration_access(self):
        (self.project / "Hello.java").write_text(
            'class Hello { public static void main(String[] args) { System.out.println("ok"); } }\n')
        result = self.invoke("run", "--", "sh", "-ec", """
            test ! -e /etc/passwd
            test ! -e /etc/java17-openjdk/management
            javac Hello.java
            java Hello
        """)
        self.assertEqual(result.strip(), "ok")
        self.assertFalse((self.project / "Hello.class").exists())

    @unittest.skipUnless(sys.platform == "linux" and shutil.which("bwrap"), "Linux bwrap only")
    def test_pid_network_filesystem_and_child_cleanup(self):
        (self.project / ".git").mkdir()
        (self.project / ".git/config").write_text("private")
        (self.project / ".env").write_text("private")
        (self.project / "external").symlink_to(self.other)
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(self.project / "host.sock"))
            result = self.invoke("run", "--", "sh", "-ec", """
                test -z "${TEST_SECRET:-}"
                test "$(cat file.txt)" = hello
                echo changed > file.txt
                test ! -e external
                test ! -e .git/config
                test ! -s .env
                test ! -S host.sock
                test ! -e /home
                readlink /proc/self/ns/pid
                readlink /proc/self/ns/net
                (sleep 2; echo leaked) &
            """, TEST_SECRET="hidden")
        self.assertEqual(len(result.splitlines()), 2)
        for namespace, inside in zip(("pid", "net"), result.splitlines()):
            self.assertNotEqual(inside, os.readlink("/proc/self/ns/" + namespace))
        self.assertEqual(self.source.read_text(), "hello")
        self.invoke("run", "--", "sh", "-c", "exit 37", code=37)


if __name__ == "__main__":
    unittest.main()
