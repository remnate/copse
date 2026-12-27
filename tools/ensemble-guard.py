#!/usr/bin/env python3
"""Check an Ensemble handoff, integrate a disjoint batch or verify a local snapshot."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import unicodedata


def git(*args, data=None):
    return subprocess.run(
        ["git", "--no-optional-locks", *args], input=data, stdout=subprocess.PIPE, check=True
    ).stdout


def require(condition, message):
    if not condition:
        raise ValueError(message)


def snapshot():
    # Hash the index separately so that staged changes under an unchanged file count too.
    digest = hashlib.sha256()
    for part in (git("rev-parse", "HEAD"), git("ls-files", "-sz")):
        digest.update(hashlib.sha256(part).digest())
    files = git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
    for name in sorted(set(files.split(b"\0")) - {b""}):
        digest.update(name + b"\0")
        try:
            info = os.lstat(name)
        except FileNotFoundError:
            digest.update(b"deleted\0")
            continue
        digest.update(str(info.st_mode).encode() + b"\0")
        if stat.S_ISLNK(info.st_mode):
            digest.update(hashlib.sha256(os.readlink(name)).digest())
        else:
            require(stat.S_ISREG(info.st_mode), "unsupported entry or submodule in snapshot")
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as src:
                require(os.path.samestat(info, os.fstat(fd)), "file replaced during snapshot")
                digest.update(hashlib.file_digest(src, "sha256").digest())
                require(info.st_ctime_ns == os.fstat(fd).st_ctime_ns, "file changed during snapshot")
    return digest.hexdigest()


def normalize(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def check_title(subject, restricted):
    require(subject.strip() and len(subject.splitlines()) == 1, "expected one nonempty title")
    require(not any(normalize(term) in normalize(subject) for term in restricted),
            "private term in title; choose a neutral description")
    require(not re.search(r"(?i)(?:bearer\s+\S+|(?:token|password|api[ _-]?key)\s*[:=]|"
                          r"\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|https?://[^/\s]*@)", subject),
            "potential private value in title")


def read_plan(filename):
    path = Path(filename).resolve(strict=True)
    require(not path.is_relative_to(Path.cwd()), "keep the handoff plan outside the project")
    plan = json.loads(path.read_text(encoding="utf-8"))
    require(isinstance(plan, dict) and isinstance(plan.get("parts"), list)
            and 1 <= len(plan["parts"]) <= 3, "expected one to three parts")
    require(isinstance(plan.get("private"), list) and
            all(isinstance(term, str) and term.strip() for term in plan["private"]),
            "list private terms explicitly, even when empty")
    for key in ("owner", "files", "fixes"):
        seen = set()
        for part in plan["parts"]:
            require(isinstance(part, dict), "invalid part")
            items = [part.get(key)] if key == "owner" else part.get(key, [])
            require(isinstance(items, list), "expected a list of " + key)
            for item in items:
                require(isinstance(item, str) and item.strip(), "empty " + key)
                if key == "files":
                    require(not Path(item).is_absolute() and ".." not in Path(item).parts
                            and item == str(Path(item)) and item != ".", "invalid project path")
                identity = item if key == "files" else normalize(item)
                require(identity not in seen, "duplicate " + key + " in handoff")
                seen.add(identity)
    return plan


def check_batch(plan, apply):
    base = plan.get("base")
    require(base == git("rev-parse", "HEAD").decode().strip(), "base changed; reconcile the batch")
    patches = []
    for part in plan["parts"]:
        tip = part.get("commit")
        if tip is None and not apply:
            continue  # Before delegation only ownership and the base are known.
        require(isinstance(tip, str) and re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", tip),
                "expected full worker commit IDs")
        git("merge-base", "--is-ancestor", base, tip)
        for subject in git("log", "--format=%s", base + ".." + tip).decode().splitlines():
            check_title(subject, plan["private"])
        diff = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"]
        changed = git(*diff, "--name-only", "-z", base, tip, "--").decode().split("\0")
        require(set(changed) - {""} <= set(part.get("files", [])), "change outside assigned files")
        patches.append(git(*diff, "--binary", base, tip, "--"))
    if apply:
        require(not git("status", "--porcelain", "--untracked-files=all"),
                "preserve local changes; integrate into a clean checkout")
        patch = b"".join(patches)
        require(patch, "empty batch")
        git("apply", "--index", "--check", data=patch)
        git("apply", "--index", data=patch)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("snapshot")
    verify = commands.add_parser("verify")
    verify.add_argument("digest")
    verify.add_argument("command", nargs=argparse.REMAINDER)
    for action in ("plan", "integrate", "title"):
        commands.add_parser(action).add_argument("plan")
    args = parser.parse_args()
    require(not git("rev-parse", "--show-prefix").strip(), "run from the Git project root")
    if args.action == "snapshot":
        print(snapshot())
    elif args.action == "verify":
        require(args.digest == snapshot(), "snapshot changed before the check")
        require(args.command and sys.argv[3] == "--", "expected -- COMMAND")
        subprocess.run([sys.executable, "-I", Path(__file__).with_name("ensemble-run.py"), "run", "--",
                        *args.command], check=True)
        require(args.digest == snapshot(), "snapshot changed during the check")
        print("Verified snapshot", args.digest)
    elif args.action == "title":
        check_title(sys.stdin.read(), read_plan(args.plan)["private"])
    elif args.action == "plan":
        check_batch(read_plan(args.plan), False)
    else:
        # Cooperating leads take turns. Recheck base, ownership and cleanliness *inside* the lock.
        lock = Path(os.fsdecode(git("rev-parse", "--git-path", "copse-integration.lock").strip()))
        with os.fdopen(os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), "wb") as fd:
            fcntl.flock(fd, fcntl.LOCK_EX)
            check_batch(read_plan(args.plan), True)
        print("Batch staged. Run the integrated checks before committing.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print("Ensemble:", error, file=sys.stderr)
        sys.exit(1)
