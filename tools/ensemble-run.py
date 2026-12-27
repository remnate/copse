#!/usr/bin/env python3
"""Run a disposable offline check or prepare an explicitly selected local archive."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile


def sensitive(name, *, source_module=False):
    name = name.casefold()
    return (
        name in {".git", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".npmrc",
                 ".netrc", ".pypirc", ".git-credentials", ".config"}
        or name.startswith((".env", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"))
        or name.endswith((".env", ".pem", ".key", ".p12", ".pfx", ".ppk", ".jks", ".kdbx",
                          ".keystore", ".gpg", ".der", ".ovpn"))
        or not source_module and re.search(r"(^|[._-])(secrets?|credentials?|private[-_]?key)(\.|$)", name)
    )


def refuse(error):
    raise error


def masks(project, hidden, omitted):
    # Mask existing private files and host sockets, including those in subprojects.
    for root, dirs, files in os.walk(project, onerror=refuse):
        for name in dirs[:] + files:
            path = Path(root, name)
            mode = path.lstat().st_mode
            hide = str(path.relative_to(project)) in hidden
            if stat.S_ISLNK(mode):
                if hide or sensitive(name):
                    raise ValueError(f"private symlink in project: {path}")
                continue
            # A dependency loader or settings route can be named credentials.mjs or *.secrets.tsx.
            # This exception is local to execution. Packages for transfer use the stricter filter.
            source = stat.S_ISREG(mode) and (
                ("node_modules" in path.parts and path.suffix in {".js", ".cjs", ".mjs", ".ts"})
                or ("routes" in path.parts and path.suffix in {".tsx", ".jsx"})
            )
            if not hide and not sensitive(name, source_module=source) and (
                    stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                continue
            target = "/work/" + str(path.relative_to(project))
            if stat.S_ISDIR(mode):
                dirs.remove(name)
            if hide:
                omitted.append(target)
            elif stat.S_ISDIR(mode):
                yield from ("--tmpfs", target)
            else:
                yield from ("--ro-bind", "/dev/null", target)


def jdk_mounts():
    # OpenJDK on some distributions links its configuration outside /usr.
    # Expose only the public JVM security properties, never the entire conf tree.
    files = {p.resolve() for p in Path("/usr/lib/jvm").glob("*/conf/security/java.security")}
    for path in sorted(files):
        if re.fullmatch(r"/etc/java-?[0-9]+-openjdk/security/java\.security", str(path)):
            info = path.stat()
            if stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_mode & stat.S_IROTH:
                yield from ("--ro-bind", str(path), str(path))
    # Debian launchers normally point into /etc/alternatives.
    for name in ("java", "javac"):
        link = Path("/etc/alternatives", name)
        if link.is_symlink():
            executable = link.resolve()
            if executable.is_relative_to("/usr/lib/jvm") and executable.name == name:
                yield from ("--symlink", str(executable), str(link))


def run(project, command, hidden=()):
    bwrap = shutil.which("bwrap", path=os.defpath)
    if sys.platform != "linux" or not bwrap:
        raise ValueError("run needs Linux and bubblewrap with --tmp-overlay support")
    if not command:
        raise ValueError("supply a command after --")
    # The PID namespace's init reaps descendants. No process lookup or host-wide signals.
    omitted = []
    mounts = list(masks(project, set(hidden), omitted))
    if omitted:
        # Remove generated outputs only inside the disposable overlay. Mounting
        # an empty directory there would keep it present and block clean builds.
        command = [
            "/usr/bin/python3", "-I", "-S", "-c",
            "import os,shutil,sys\n"
            "n = 2 + int(sys.argv[1])\n"
            "for path in sys.argv[2:n]:\n"
            "    try: os.unlink(path)\n"
            "    except IsADirectoryError: shutil.rmtree(path)\n"
            "os.execvp(sys.argv[n], sys.argv[n:])",
            str(len(omitted)), *omitted, *command,
        ]
    args = [
        bwrap, "--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL",
        "--die-with-parent", "--new-session", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--dir", "/tmp/home", "--ro-bind", "/usr", "/usr",
        "--ro-bind", "/bin", "/bin", "--ro-bind", "/lib", "/lib",
        "--ro-bind-try", "/lib64", "/lib64", *jdk_mounts(), "--overlay-src", str(project),
        "--tmp-overlay", "/work", *mounts, "--chdir", "/work", "--", *command,
    ]
    # Direct runs also need a fresh Python import cache, even without a Git index.
    env = {"PATH": "/usr/bin:/bin", "HOME": "/tmp/home", "LANG": "C.UTF-8", "CI": "true",
           "PYTHONPYCACHEPREFIX": "/tmp/pycache"}
    return subprocess.run(args, stdin=subprocess.DEVNULL, env=env).returncode


def open_regular(path):
    # Open each component relative to its pinned parent. O_NONBLOCK also handles FIFOs.
    fd = os.open("/" if path.is_absolute() else ".", os.O_DIRECTORY)
    try:
        for part in path.parts[int(path.is_absolute()):-1]:
            child = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        src = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    finally:
        os.close(fd)
    info = os.fstat(src)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        os.close(src)
        raise ValueError(f"expected a single regular file: {path}")
    return os.fdopen(src, "rb")


def checksum(stream):
    stream.seek(0)
    digest = hashlib.sha256()
    overlap = b""
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        if re.search(rb"-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----", overlap + block):
            raise ValueError("private key in archive")
        overlap = block[-128:]
        digest.update(block)
    return digest.hexdigest()


def pack(project, output, files, expected):
    if (not output.is_absolute() or output.parent.resolve(strict=True) != output.parent
            or output.is_relative_to(project)):
        raise ValueError("use an absolute archive path outside the project, without symlinks")
    if len(set(files)) != len(files):
        raise ValueError("duplicate selection")
    # Stable archive headers make a repeat check independent of mtimes, uid and input order.
    with tempfile.NamedTemporaryFile(dir=output.parent) as tmp:
        with tarfile.open(fileobj=tmp, mode="w") as archive:
            for name in sorted(files):
                path = Path(name)
                if (path.is_absolute() or not name.isprintable() or "\\" in name
                        or str(path) != name or not path.parts
                        or any(part == ".." or sensitive(part) for part in path.parts)):
                    raise ValueError(f"unsafe or private path: {name!r}")
                with open_regular(path) as src:
                    info = os.fstat(src.fileno())
                    entry = tarfile.TarInfo(name)
                    entry.size = info.st_size
                    archive.addfile(entry, src)
                    if os.fstat(src.fileno()).st_ctime_ns != info.st_ctime_ns:
                        raise ValueError(f"changed during read: {name}")
        digest = checksum(tmp)
        if expected is not None and digest != expected:
            raise ValueError("selection does not match the approved SHA-256")
        try:
            os.link(tmp.name, output)  # Publish atomically, never replace a user's file.
        except FileExistsError:
            with open_regular(output) as previous:
                if checksum(previous) != digest:
                    raise ValueError("selection or bytes changed; approve a new archive path")
    print(f"{digest}  {output}")
    return 0


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    modes = cli.add_subparsers(dest="mode", required=True)
    test = modes.add_parser("run", help="Linux only, from the project root")
    test.add_argument("--hide-output", action="append", default=[], help=argparse.SUPPRESS)
    test.add_argument("command", nargs=argparse.REMAINDER)
    bundle = modes.add_parser("pack", help="prepare a tar locally, never upload")
    bundle.add_argument("--expect", help="require this approved SHA-256 on every retry")
    bundle.add_argument("output", type=Path)
    bundle.add_argument("files", nargs="+")
    args = cli.parse_args()
    try:
        project = Path.cwd()
        if Path.home().resolve().is_relative_to(project):
            raise ValueError("choose a project below or outside the home directory")
        if args.mode == "run":
            cmd = args.command
            return run(project, cmd[1:] if cmd[:1] == ["--"] else cmd, args.hide_output)
        return pack(project, args.output, args.files, args.expect)
    except (OSError, ValueError, tarfile.TarError) as error:
        cli.error(str(error))


if __name__ == "__main__":
    sys.exit(main())
