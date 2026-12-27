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
import tempfile
import unicodedata


def git(*args, data=None, env=None):
    return subprocess.run(
        ["git", "--no-optional-locks", *args], input=data, stdout=subprocess.PIPE, check=True, env=env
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


def ignored_outputs(index_git):
    # A directory containing tracked sources may be listed one ignored child at a time.
    paths = index_git("ls-files", "--ignored", "--others", "--directory",
                      "--exclude-standard", "-z")
    for raw in paths.split(b"\0"):
        path = Path(os.fsdecode(raw))
        if "node_modules" not in path.parts and any(p in (".build", "dist") for p in path.parts):
            yield path


def validate_copse_sources(cache, version, overlay, patch):
    # Reproduce build.sh in a disposable index and object database. No writes to the cache.
    require(cache.resolve() == cache and (cache / ".git").is_dir(), "invalid Copse cache")
    with tempfile.TemporaryDirectory() as directory:
        objects = Path(directory, "objects")
        objects.mkdir()
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(directory, "index")),
                   GIT_OBJECT_DIRECTORY=str(objects),
                   GIT_ALTERNATE_OBJECT_DIRECTORIES=str(cache / ".git/objects"))

        def cached(*args, data=None):
            return git("-C", str(cache), *args, data=data, env=env)

        require(cached("rev-parse", "HEAD") == cached("rev-parse", f"refs/tags/v{version}^{{commit}}"),
                "wrong upstream version in Copse cache")
        cached("read-tree", "HEAD")
        paths = b"".join(os.fsencode(p.relative_to(overlay)) + b"\0" for p in overlay.rglob("*")
                         if p.is_file() or p.is_symlink())
        if paths:
            cached("--literal-pathspecs", f"--work-tree={overlay}", "add", "-f",
                   "--pathspec-from-file=-", "--pathspec-file-nul", data=paths)
        cached("apply", "--cached", data=patch.read_bytes())
        try:
            cached("update-index", "--refresh")
        except subprocess.CalledProcessError as error:
            raise ValueError("stale Copse cache; rebuild from the current snapshot") from error
        require(not cached("ls-files", "--others", "--exclude-standard", "-z"),
                "unexpected sources in Copse cache; rebuild before checking")
        # Let only the verified cache sources through. Its own generated outputs
        # are ignored by the upstream repository and must stay invisible to tests.
        return list(ignored_outputs(cached))


def check_outputs():
    root = Path.cwd()
    version_file, overlay, patch = root / "UPSTREAM_VERSION", root / "overlay", root / "patches/hooks.patch"
    hidden = set(ignored_outputs(git))
    if version_file.is_file() and overlay.is_dir() and patch.is_file():
        version = version_file.read_text().strip()
        require(re.fullmatch(r"[a-zA-Z0-9._+-]+", version), "invalid upstream version")
        cache = root / ".build" / f"t3code-{version}"
        if cache.exists():
            nested = validate_copse_sources(cache, version, overlay, patch)
            hidden.discard(Path(".build"))
            hidden.discard(cache.relative_to(root))
            hidden.update(cache.relative_to(root) / path for path in nested)
            hidden.update(p.relative_to(root) for p in cache.parent.iterdir() if p != cache)
    return sorted(str(p) for p in hidden)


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
    for part in plan["parts"]:
        require(isinstance(part, dict), "invalid part")
        # Legacy plans can have an observer with no assigned changes.
        writer = part.get("files") or part.get("fixes") or part.get("commit") is not None
        role = part.setdefault("role", "writing" if writer else "read-only")
        require(role in ("writing", "read-only"), "expected a writing or read-only role")
        if role == "read-only":
            require(part.get("commit") is None and not part.get("fixes"),
                    "read-only parts cannot supply commits or own fixes")
    for key in ("owner", "files", "fixes"):
        seen = set()
        for part in plan["parts"]:
            items = [part.get(key)] if key == "owner" else part.get(key, [])
            require(isinstance(items, list), "expected a list of " + key)
            for item in items:
                require(isinstance(item, str) and item.strip(), "empty " + key)
                if key == "files":
                    require(not Path(item).is_absolute() and ".." not in Path(item).parts
                            and item == str(Path(item)) and item != ".", "invalid project path")
                    if part["role"] == "read-only":
                        continue  # Readers can inspect a writer's files.
                identity = item if key == "files" else normalize(item)
                require(identity not in seen, "duplicate " + key + " in handoff")
                seen.add(identity)
    return plan


def batch_key(plan, filename):
    # Bind the receipt to this plan and the assignments, without storing private terms.
    parts = [{k: v for k, v in part.items() if k != "commit"} for part in plan["parts"]]
    identity = [str(Path(filename).resolve()), plan["base"], parts]
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def tree_changes(base, tip):
    # Each raw record contains the old and new modes and full object IDs. Disable
    # rename detection so each record has exactly one NUL-delimited path.
    records = git("diff-tree", "-r", "--no-commit-id", "--no-renames", "--raw",
                  "--no-abbrev", "--ignore-submodules=none", "-z", base, tip, "--")
    fields = records.split(b"\0")[:-1]
    return dict(zip(map(os.fsdecode, fields[1::2]), fields[::2], strict=True))


def preflight(changes):
    # git apply can change one file before discovering another directory is read-only.
    for name in changes:
        parent = Path(name).parent
        while not parent.exists():
            parent = parent.parent
        require(os.access(parent, os.W_OK | os.X_OK), f"cannot update directory: {parent}")


def restore_partial(initial, changes, candidate_env):
    # On a write error Git normally discards its index lock but can leave worktree
    # writes behind. Restore only paths still matching the exact candidate.
    if git("write-tree").decode().strip() != initial:
        return
    for name, record in changes.items():
        before, after, *_ = record.split()
        path = Path(name)
        if after == b"000000":
            if not os.path.lexists(path):
                git("checkout-index", "--", name)  # never overwrite a new file
        elif not git("--literal-pathspecs", "diff", "--no-ext-diff", "--name-only",
                     "--", name, env=candidate_env):
            if before == b":000000":
                path.unlink()
            else:
                git("checkout-index", "--force", "--", name)


def apply_batch(base, initial, patch, expected):
    flags = ["-p1", "--whitespace=nowarn"]
    with tempfile.TemporaryDirectory() as directory:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(directory, "index")))
        git("read-tree", initial, env=env)
        git("apply", "--cached", *flags, data=patch, env=env)
        candidate = git("write-tree", env=env).decode().strip()
        require(tree_changes(base, candidate) == expected,
                "candidate paths or contents differ from worker commits")
        changes = tree_changes(initial, candidate)
        preflight(changes)
        git("update-index", "--refresh")
        git("apply", "--index", "--check", *flags, data=patch)
        require(git("write-tree").decode().strip() == initial and
                git("rev-parse", "HEAD").decode().strip() == base,
                "index or base changed during validation")
        try:
            git("apply", "--index", *flags, data=patch)
        except (OSError, subprocess.CalledProcessError):
            restore_partial(initial, changes, env)
            raise
    require(git("write-tree").decode().strip() == candidate, "staged tree differs from candidate")
    return candidate


def check_batch(plan, receipt=None, filename=None):
    base = plan.get("base")
    require(base == git("rev-parse", "HEAD").decode().strip(), "base changed; reconcile the batch")
    previous = {}
    if receipt is not None:
        key = batch_key(plan, filename)
        saved = json.loads(receipt.read() or b"{}")
        initial = git("write-tree").decode().strip()
        # Keep the legacy top-level receipt readable and retain each plan's
        # latest tips even if another plan was staged and then fully reverted.
        history = saved.get("history", {})
        if "plan" in saved:
            history[saved["plan"]] = dict(tree=saved["tree"], tips=saved["tips"])
        dirty = git("status", "--porcelain", "--untracked-files=all")
        if key in history or dirty:
            require((not dirty or saved.get("plan") == key) and
                    history.get(key, {}).get("tree") == initial,
                    "index differs from this plan's last staged batch")
            require(not git("diff", "--name-only", "-z") and
                    not git("ls-files", "--others", "--exclude-standard", "-z"),
                    "preserve unstaged or untracked changes")
            previous = history[key]["tips"]

    patches, tips, expected = [], {}, {}
    for part in plan["parts"]:
        if part["role"] == "read-only":
            continue
        tip = part.get("commit")
        if tip is None and receipt is None:
            continue  # Before delegation only ownership and the base are known.
        require(isinstance(tip, str) and re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", tip),
                "expected full worker commit IDs")
        owner = part["owner"]
        tips[owner] = tip
        start = previous.get(owner, base)
        git("merge-base", "--is-ancestor", start, tip)
        for subject in git("log", "--format=%s", base + ".." + tip).decode().splitlines():
            check_title(subject, plan["private"])
        changed = tree_changes(base, tip)
        require(changed.keys() <= set(part.get("files", [])), "change outside assigned files")
        expected.update(changed)
        if receipt is not None and tip != start:
            patches.append(git("diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color",
                               "--src-prefix=a/", "--dst-prefix=b/", "--unified=3", "--binary", start, tip, "--"))
    if receipt is not None:
        patch = b"".join(patches)
        require(patch, "no new changes to integrate")
        tree = apply_batch(base, initial, patch, expected)
        receipt.seek(0)
        history.pop(key, None)
        receipt.write(json.dumps(dict(plan=key, tree=tree, tips=tips, history=history)).encode())
        receipt.truncate()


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
        hidden = check_outputs()
        flags = ["--hide-output=" + path for path in hidden]
        subprocess.run([sys.executable, "-I", Path(__file__).with_name("ensemble-run.py"), "run",
                        *flags, "--", *args.command], check=True, stderr=subprocess.STDOUT)
        require(args.digest == snapshot(), "snapshot changed during the check")
        require(hidden == check_outputs(), "build outputs changed during the check")
        print("Verified snapshot", args.digest)
    elif args.action == "title":
        check_title(sys.stdin.read(), read_plan(args.plan)["private"])
    elif args.action == "plan":
        check_batch(read_plan(args.plan))
    else:
        # Cooperating leads take turns. Recheck base, ownership and cleanliness *inside* the lock.
        lock = Path(os.fsdecode(git("rev-parse", "--git-path", "copse-integration.lock").strip()))
        with os.fdopen(os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "r+b") as fd:
            fcntl.flock(fd, fcntl.LOCK_EX)
            check_batch(read_plan(args.plan), fd, args.plan)
        print("Batch staged. Run the integrated checks before committing.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print("Ensemble:", error, file=sys.stderr)
        sys.exit(1)
