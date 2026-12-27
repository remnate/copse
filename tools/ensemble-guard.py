#!/usr/bin/env python3
"""Check an Ensemble handoff, integrate a disjoint batch or verify a local snapshot."""
import argparse
from contextlib import contextmanager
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


def snapshot(exclude=frozenset()):
    # Hash the index separately so that staged changes under an unchanged file count too.
    digest = hashlib.sha256()
    for part in (git("rev-parse", "HEAD"), git("ls-files", "-sz")):
        digest.update(hashlib.sha256(part).digest())
    files = git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
    for name in sorted(set(files.split(b"\0")) - {b""}):
        if name in exclude:
            continue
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


OUTPUT_DIRS = (".build", "dist", "__pycache__")
BYTECODE = (".pyc", ".pyo")


def ignored_outputs(index_git, root, cache=None):
    # Git collapses ignored directories, even above the actual output (build/app/dist).
    # Walk only these untracked trees. Keep the largest masks that spare dependencies
    # and the validated cache, which has its own index and ignore rules.
    # An untracked .pyc can still satisfy Python's timestamp and size check.
    # Keep tracked inputs and dependencies, even in mixed cache directories.
    untracked = index_git("ls-files", "--others", "--exclude-standard", "-z", "--", "*.pyc", "*.pyo")
    hidden = set()
    for raw in untracked.split(b"\0"):
        path = Path(os.fsdecode(raw))
        if path.name.endswith(BYTECODE) and "node_modules" not in path.parts:
            hidden.add(path)

    pending = []
    paths = index_git("ls-files", "--ignored", "--others", "--directory",
                      "--exclude-standard", "-z")
    for raw in paths.split(b"\0"):
        path = Path(os.fsdecode(raw))
        if not raw or "node_modules" in path.parts or (cache and path.is_relative_to(cache)):
            continue
        output = any(part in OUTPUT_DIRS for part in path.parts)
        if raw.endswith(b"/"):
            pending.append((path, output, None))
        elif output or path.name.endswith(BYTECODE):
            hidden.add(path)

    # Revisit output directories after their children. Collapse them to one mask
    # where possible, without holding open descriptors for all their ancestors.
    while pending:
        path, output, children = pending.pop()
        if children is not None:
            if all(child in hidden for child in children):
                hidden.difference_update(children)
                hidden.add(path)
            continue
        children = []
        if output:
            pending.append((path, True, children))
        with os.scandir(root / path) as entries:
            for entry in entries:
                if entry.name == ".git":
                    continue
                child = path / entry.name
                if output:
                    children.append(child)
                if child == cache or entry.name == "node_modules":
                    continue
                hide = output or entry.name in OUTPUT_DIRS
                if entry.is_dir(follow_symlinks=False):
                    pending.append((child, hide, None))
                elif hide or entry.name.endswith(BYTECODE):
                    hidden.add(child)
    return hidden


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
        return ignored_outputs(cached, cache)


def check_outputs():
    root = Path.cwd()
    version_file, overlay, patch = root / "UPSTREAM_VERSION", root / "overlay", root / "patches/hooks.patch"
    hidden = set()
    keep = None
    if version_file.is_file() and overlay.is_dir() and patch.is_file():
        version = version_file.read_text().strip()
        require(re.fullmatch(r"[a-zA-Z0-9._+-]+", version), "invalid upstream version")
        cache = root / ".build" / f"t3code-{version}"
        if cache.exists():
            nested = validate_copse_sources(cache, version, overlay, patch)
            keep = cache.relative_to(root)
            hidden.update(keep / path for path in nested)
    hidden.update(ignored_outputs(git, root, keep))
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


def preflight(before, after):
    # A file being deleted can be the parent of an incoming path.
    for path in before.keys() | after.keys():
        parent = path.parent
        while parent in before or not parent.is_dir():
            parent = parent.parent
        require(os.access(parent, os.W_OK | os.X_OK), f"cannot update directory: {parent}")
    return verify_blobs(before)


def verify_blobs(expected, env=None):
    originals = {path: path.lstat() for path in expected}
    require(all(stat.S_ISREG(i.st_mode) or stat.S_ISLNK(i.st_mode) for i in originals.values()),
            "cannot replace a submodule or special file")
    # diff and apply can trust the index's stat cache even when the file changed.
    # Ask Git to apply the path's clean filters to the actual bytes. Symlink
    # blobs contain the destination name, never the file it points to.
    for path, info in originals.items():
        if stat.S_ISLNK(info.st_mode):
            blob = git("hash-object", "--stdin", data=os.fsencode(os.readlink(path)), env=env)
        else:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as src:
                require(os.path.samestat(info, os.fstat(fd)), f"file replaced: {path}")
                blob = subprocess.run(
                    ["git", "--no-optional-locks", "hash-object", f"--path={path}", "--stdin"],
                    stdin=src, stdout=subprocess.PIPE, check=True, env=env,
                ).stdout
        require(blob.strip() == expected[path], f"working file does not match Git blob: {path}")
    return originals


def unchanged(path, info, *, moved=False):
    try:
        current = path.lstat()
    except OSError:
        return False
    # A rename or hard link changes ctime, even without a content change.
    return (os.path.samestat(current, info) and current.st_mode == info.st_mode
            and current.st_mtime_ns == info.st_mtime_ns and current.st_size == info.st_size
            and (moved or current.st_ctime_ns == info.st_ctime_ns))


@contextmanager
def recovery_directory(path):
    # A concurrent writer can replace a removed directory with a symlink.
    # Walk one component at a time, pinning each parent during restoration.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(".", flags)
    try:
        for name in path.parts:
            child = os.open(name, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def publish_files(index, lock, base, candidate, before, after, incoming):
    # Keep originals outside the automatically cleaned checkout. If another writer
    # occupies a path during recovery, leave that writer's file and the backup intact.
    backup = Path(tempfile.mkdtemp(prefix="copse-recovery-", dir=index.parent))
    saved, published, removed, created = [], {}, {}, []
    try:
        for path, info in before.items():
            require(unchanged(path, info), f"file changed during integration: {path}")
            original = backup / str(len(saved))
            path.rename(original)
            saved.append((path, original))
            require(unchanged(original, info, moved=True), f"file replaced during integration: {path}")

        # Remove only empty directories that block a directory-to-file transition.
        parents = {d for path in before for d in path.parents}
        for directory in sorted(parents, key=lambda d: -len(d.parts)):
            if directory in after or after.keys() & directory.parents:
                mode = directory.stat().st_mode
                directory.rmdir()
                removed[directory] = mode

        for path in sorted(after):
            for parent in reversed(path.parents):
                if not os.path.lexists(parent):
                    parent.mkdir()
                    created.append(parent)
                require(stat.S_ISDIR(parent.lstat().st_mode), f"unsafe parent: {parent}")
            # Publish without replacement. A matching blob (even byte-for-byte)
            # cannot establish who created a file on a failed write.
            source = incoming / path
            info = source.lstat()
            os.link(source, path, follow_symlinks=False)
            linked = source.lstat()
            require(unchanged(path, info, moved=True), f"file changed during integration: {path}")
            published[path] = linked

        env = dict(os.environ, GIT_INDEX_FILE=str(lock))
        git("update-index", "--refresh", env=env)
        require(git("write-tree", env=env).decode().strip() == candidate and
                git("rev-parse", "HEAD").decode().strip() == base, "index or base changed during integration")
        verify_blobs(after, env=env)
        deleted = before.keys() - after.keys() - set(created)
        require(all(after.keys() & path.parents or not os.path.lexists(path) for path in deleted) and
                all(unchanged(path, info) for path, info in published.items()) and
                all(unchanged(original, before[path], moved=True) for path, original in saved),
                "concurrent modification during integration")
        yield
    except BaseException:
        for path, info in published.items():
            if unchanged(path, info):
                # A writer can still replace the path after the check. Move
                # first, then verify the captured inode before discarding it.
                captured = backup / str(len(saved))
                try:
                    with recovery_directory(path.parent) as parent:
                        os.rename(path.name, captured, src_dir_fd=parent)
                    if unchanged(captured, info, moved=True):
                        captured.unlink()
                    else:
                        saved.append((path, captured))
                except OSError as error:
                    print(f"Could not roll back {path}: {error}", file=sys.stderr)
        for directory in reversed(created):
            try:
                with recovery_directory(directory.parent) as parent:
                    os.rmdir(directory.name, dir_fd=parent)
            except OSError:
                pass  # A concurrent edit can keep the new directory in use.
        for directory, mode in reversed(removed.items()):
            try:
                with recovery_directory(directory.parent) as parent:
                    os.mkdir(directory.name, 0o700, dir_fd=parent)
                with recovery_directory(directory) as restored:
                    os.fchmod(restored, stat.S_IMODE(mode))
            except FileExistsError:
                pass  # A replacement is never overwritten, even to restore permissions.
            except OSError as error:
                print(f"Could not restore directory {directory}: {error}", file=sys.stderr)
        for path, original in reversed(saved):
            try:
                with recovery_directory(path.parent) as parent:
                    os.link(original, path.name, dst_dir_fd=parent, follow_symlinks=False)
                original.unlink()
            except OSError:
                print(f"Could not restore {path}, original retained at {original}", file=sys.stderr)
        raise
    else:
        for path, original in saved:
            if unchanged(original, before[path], moved=True):
                original.unlink()
            else:
                print(f"Changed original retained at {original}", file=sys.stderr)
    finally:
        if not any(backup.iterdir()):
            backup.rmdir()


def read_receipt(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return {}
    with os.fdopen(fd, "rb") as src:
        return json.loads(src.read() or b"{}")


def recover_receipt(path, initial):
    # If publication stopped between the two renames, the index tells us
    # which complete receipt applies. An unrelated tree requires reconciliation.
    pending = path.with_suffix(".pending")
    prepared = read_receipt(pending)
    if prepared:
        if prepared.get("tree") == initial:
            os.replace(pending, path)
        else:
            require(prepared.get("previous") == initial, "index changed during recovery; reconcile the batch")
            pending.unlink()
    return read_receipt(path)


def prepare_receipt(pending, record):
    # No worktree files have moved yet. A short write or sync error here
    # must leave the previous receipt and its index untouched.
    fd, name = tempfile.mkstemp(dir=pending.parent, prefix="copse-receipt-")
    try:
        with os.fdopen(fd, "wb") as dst:
            dst.write(json.dumps(record).encode())
            dst.flush()
            os.fsync(dst.fileno())
        os.replace(name, pending)
    finally:
        Path(name).unlink(missing_ok=True)


def apply_batch(base, initial, patch, expected, receipt, record):
    flags = ["-p1", "--whitespace=nowarn"]
    git("update-index", "--refresh")
    index = Path(os.fsdecode(git("rev-parse", "--git-path", "index").rstrip(b"\n"))).absolute()
    lock = index.with_name(index.name + ".lock")
    pending = receipt.with_suffix(".pending")
    # Git commands use a private copy under the standard index lock. Publish it
    # only after all worktree writes and the final checks have succeeded.
    installed = False
    with lock.open("xb") as stream:
        try:
            stream.write(index.read_bytes())
            stream.close()
            env = dict(os.environ, GIT_INDEX_FILE=str(lock))
            require(git("write-tree", env=env).decode().strip() == initial and
                    git("rev-parse", "HEAD").decode().strip() == base,
                    "index or base changed during validation")
            git("apply", "--cached", *flags, data=patch, env=env)
            candidate = git("write-tree", env=env).decode().strip()
            require(tree_changes(base, candidate) == expected,
                    "candidate paths or contents differ from worker commits")
            changes = tree_changes(initial, candidate)
            before = {Path(p): r.split()[2] for p, r in changes.items() if not r.startswith(b":000000 ")}
            after = {Path(p): r.split()[3] for p, r in changes.items() if r.split()[1] != b"000000"}
            originals = preflight(before, after)
            git("apply", "--index", "--check", *flags, data=patch)
            with tempfile.TemporaryDirectory(dir=index.parent) as directory:
                # Recovery also needs non-replacing links, even for a delete-only batch.
                probe = Path(directory, "link-test")
                os.link(lock, probe)
                probe.unlink()
                if after:
                    paths = b"".join(os.fsencode(path) + b"\0" for path in after)
                    # --prefix changes where files go, but Git still reads attributes from
                    # the old working tree unless the new tree is explicitly selected.
                    attrs = [f"--attr-source={candidate}"] if any(
                        Path(name).name == ".gitattributes" for name in changes
                    ) else []
                    git(*attrs, "checkout-index", "--prefix=" + directory + "/", "-z", "--stdin",
                        data=paths, env=env)
                prepare_receipt(pending, dict(record, previous=initial, tree=candidate))
                with publish_files(index, lock, base, candidate, originals, after, Path(directory)):
                    os.replace(lock, index)
                    installed = True
        except BaseException:
            # After publication another Git operation may already hold a new index.lock.
            if not installed and lock.exists():
                lock.unlink()
                pending.unlink(missing_ok=True)
            raise
    os.replace(pending, receipt)


def check_batch(plan, receipt=None, filename=None):
    base = plan.get("base")
    require(base == git("rev-parse", "HEAD").decode().strip(), "base changed; reconcile the batch")
    previous = {}
    if receipt is not None:
        key = batch_key(plan, filename)
        initial = git("write-tree").decode().strip()
        saved = recover_receipt(receipt, initial)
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
        history.pop(key, None)
        record = dict(plan=key, tips=tips, history=history)
        apply_batch(base, initial, patch, expected, receipt, record)


def shared_boundary(plan, filename):
    # A shared worker cannot deliver a commit. Bind its scope, the entire index
    # and every other visible worktree input without storing the user's files.
    check_batch(plan)
    paths = set()
    for part in plan["parts"]:
        if part["role"] == "read-only":
            continue
        require(part.get("commit") is None, "keep all writers in the same shared checkout")
        require(part.get("files"), "list each shared writer's files")
        paths.update(map(os.fsencode, part["files"]))
    require(paths, "no shared writers")
    bound = batch_key(plan, filename) + snapshot(exclude=paths)
    return hashlib.sha256(bound.encode()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("snapshot")
    verify = commands.add_parser("verify")
    verify.add_argument("digest")
    verify.add_argument("command", nargs=argparse.REMAINDER)
    shared = commands.add_parser("shared-check")
    shared.add_argument("plan")
    shared.add_argument("baseline")
    for action in ("plan", "integrate", "title", "shared-start"):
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
    elif args.action == "shared-start":
        print(shared_boundary(read_plan(args.plan), args.plan))
    elif args.action == "shared-check":
        candidate = snapshot()
        require(shared_boundary(read_plan(args.plan), args.plan) == args.baseline,
                "shared plan, index or files outside the assignments changed; reconcile before checking")
        # verify rechecks this exact digest before and after running the acceptance test.
        print(candidate)
    elif args.action == "title":
        check_title(sys.stdin.read(), read_plan(args.plan)["private"])
    elif args.action == "plan":
        check_batch(read_plan(args.plan))
    else:
        # Cooperating leads take turns. Recheck base, ownership and cleanliness *inside* the lock.
        # The flock inode must survive every replacement of the legacy receipt.
        receipt = Path(os.fsdecode(git("rev-parse", "--git-path", "copse-integration.lock").rstrip(b"\n")))
        lock = receipt.with_suffix(".flock")
        with os.fdopen(os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "r+b") as fd:
            fcntl.flock(fd, fcntl.LOCK_EX)
            check_batch(read_plan(args.plan), receipt, args.plan)
        print("Batch staged. Run the integrated checks before committing.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print("Ensemble:", error, file=sys.stderr)
        sys.exit(1)
