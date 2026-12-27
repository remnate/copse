# Local Ensemble checks

Install the two Python helpers as described in the repository README. Run from the Git root. Use the trusted installed copies, especially when inspecting a third-party project. They run on demand. They install no hooks and send no data.

## One integration queue

The lead keeps a private plan file outside the project. Give each file and defect one writer. Set `role` to `read-only` for research and review, or `writing` for implementation. Readers can inspect the same files as writers but cannot supply commits or own fixes. A legacy entry with no role is a writer if it specifies files, fixes or a commit. Use full commit IDs. The private list contains terms that should stay out of titles, including spoilers. Keep actual credentials out of the plan.

```json
{"base":"<current HEAD>","private":["chapter ending"],"parts":[
  {"owner":"research","role":"read-only","files":["src/ui.ts"]},
  {"owner":"client","role":"writing","files":["src/ui.ts"],"fixes":["door"]},
  {"owner":"server","role":"writing","files":["src/server.ts"],"fixes":["inventory"]}
]}
```

```sh
guard="$HOME/.local/share/copse/ensemble-guard.py"
python3 -I "$guard" plan "$plan"
printf '%s\n' 'Fix navigation' | python3 -I "$guard" title "$plan"
```

Set `plan` to the file path beforehand. Add a full `commit` for each writer. Skip integration for review-only plans. Run `python3 -I "$guard" integrate "$plan"` on a clean checkout for authorized changes. Cooperating leads take turns under a Git lock. The helper validates the base, titles and ownership, applies the patch in a temporary index and compares all changed paths, file modes and object IDs with the worker commits before staging the batch. The helper fixes diff prefixes, context and whitespace handling and refreshes stale index timestamps before applying the patch. Before moving files it checks destination permissions and hard link support, then reads each affected original and compares its Git blob ID with the staged version. This also checks files with unchanged sizes and timestamps. Git applies the path's clean filters to regular files. A symlink is checked by its target text. The index and worktree must share a filesystem. The helper prepares the new files separately, creates each destination without overwriting it and replaces the index only after a final check. It can replace a file with a directory and reverse that change. Batches updating `.gitattributes` require Git with `--attr-source` support. The helper applies the new tree's attributes when preparing the working files and checks the resulting bytes through Git's clean filters.

If a write fails, recovery checks file identity before undoing the batch. If another writer has occupied an original path or directory, recovery preserves their change, reports the blocked path and continues restoring independent files. The helper prints where to find the original in a `copse-recovery-*` folder beside the index. Inspect the worktree, index and any retained files before retrying. A process crash, a still-open writer or an error after index replacement can require manual recovery. It never commits or pushes. Title checks catch listed terms and common accidental disclosures.

For a correction, the writer commits on top of the existing worker tip. Update only that writer's `commit` in the same plan and rerun `integrate`. The receipt records the current plan, staged tree and worker tips by plan fingerprint. Older single-plan records are read automatically. Only new changes are applied, leaving other writers' work staged. A repeated batch with no changes is rejected. A full revert preserves the latest writer tips even after another plan runs, so a late delivery cannot restore the reverted change. If the base, assignments, previous tips or staged tree differ, or there are unrelated unstaged or untracked changes, reconcile manually. Never reset someone's work to clear a check.

The helper serializes integrations with `copse-integration.flock` in the Git directory. It writes and syncs a complete `copse-integration.pending` receipt before moving any project files. After replacing the index it promotes the receipt to `copse-integration.lock`. If the final rename fails, retrying compares the staged tree to the previous and intended trees and recovers the matching receipt. An unrelated index stops recovery so you can reconcile it without losing the saved history.

## Existing edits in a shared checkout

If a writer needs local edits or the lead's checkout is dirty, keep every writer in the same shared checkout. Use the same plan with exact project-relative files for each writer. Leave commit IDs out. Before dispatch and after the writers finish, run the corresponding commands below.

```sh
python3 -I "$guard" plan "$plan"
baseline=$(python3 -I "$guard" shared-start "$plan")
# Let the writers finish, then review the combined changes.
candidate=$(python3 -I "$guard" shared-check "$plan" "$baseline")
```

Keep the baseline outside the checkout for later corrections. Stop on any command failure. The check binds the plan, HEAD, the full Git index and the tracked and non-ignored files outside the assigned paths. It leaves the index and working files alone. It cannot distinguish writers within an assigned file, so compare the result with the original edits before approving it. An unexpected change requires reconciliation. Use the printed candidate digest for verification. Keep the shared checkout uncommitted through checks. Do not combine shared writers with worktree commits in one batch.

## Check a frozen version

Run `python3 -I "$guard" snapshot`. This hashes HEAD, the index, tracked contents and non-ignored new files. Ignored inputs and external services are outside the digest. Unsupported special entries and submodules can prevent verification.

During `verify`, the disposable overlay excludes ignored `.build`, `dist`, `__pycache__`, `*.pyc` and `*.pyo` outputs, including those nested under ignored parents such as `build/client/dist`. Untracked Python bytecode outside dependencies is also hidden when Git has no ignore rule for it. Direct runs use an isolated Python cache under `/tmp`. Fully ignored output directories can be removed and recreated by a clean build. Even when tracked files share a directory with old build products, the latter are omitted in the disposable overlay. Host files are preserved. Installed dependencies remain available. For Copse, a prepared `.build/t3code-<version>` can supply tests. The guard reconstructs the pinned release, overlay and patch in a temporary Git index and verifies the cached sources before and after the check. It rejects stale, missing or extra source files, masks generated outputs ignored by the nested T3 checkout and leaves the cache untouched. Refresh a stale build separately in a disposable checkout before relying on it. The guard does not certify dependency contents or compiled bundles.

Give the checker the resulting digest in `Snapshot: DIGEST` and one direct acceptance command in `Check: npm test`. Use plain arguments without shell operators. The last command in the checker run must use the full installed path, the digest and those exact arguments.

```text
python3 -I /home/me/.local/share/copse/ensemble-guard.py verify DIGEST -- npm test
```

It checks the snapshot before and after execution. T3 must record the matching command on the final attempt. An explicit exit code must be zero. If the provider omits it, Copse also requires the helper's output confirming that exact snapshot. The helper joins both output streams before printing the final confirmation. A static review can still report findings. The UI does not treat prose alone as proof. A successful command cannot guarantee adequate tests. Keep a negative control for critical behavior and try the user journey independently.

## Limits of the helpers

- `ensemble-run.py run -- COMMAND` runs an offline process in a new PID namespace with disposable project writes. Requires Linux, unprivileged user namespaces and Bubblewrap with `--tmp-overlay`. System programs under /usr are visible. For OpenJDK installations whose configuration points outside /usr, the runner exposes the root-owned, publicly readable `java.security` file under `/etc/java17-openjdk/security/` or a similar versioned OpenJDK directory read-only and resolves the system java and javac alternatives. Other host configuration stays private. Git metadata, common credential paths and host sockets are masked. Use a minimal checkout free of private data. This does not confine the agent itself, enforce resource quotas or protect commands launched outside it.
- `ensemble-run.py pack /absolute/outside.tar -- path1 path2` prepares only selected regular files. Inspect their contents before any separately authorized transfer. Save the printed digest and on every retry use `pack --expect DIGEST /absolute/outside.tar -- path1 path2`. Changed bytes, changed selections and common secret paths are rejected. No archive is sent by this tool.
- Run tests with `python3 -B -m unittest discover -s tools`. Real process isolation tests need a supported Linux environment.
