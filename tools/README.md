# Local Ensemble checks

Install the two Python helpers as described in the repository README. Run from the Git root. Use the trusted installed copies, especially when inspecting a third-party project. They run on demand. They install no hooks and send no data.

## One integration queue

The lead keeps a private plan file outside the project. Give each file and each defect one owner. Use full commit IDs. The private list contains terms that should stay out of titles, including spoilers. Keep actual credentials out of the plan.

```json
{"base":"<current HEAD>","private":["chapter ending"],"parts":[
  {"owner":"client","files":["src/ui.ts"],"fixes":["door"]},
  {"owner":"server","files":["src/server.ts"],"fixes":["inventory"]}
]}
```

```sh
guard="$HOME/.local/share/copse/ensemble-guard.py"
python3 -I "$guard" plan "$plan"
printf '%s\n' 'Fix navigation' | python3 -I "$guard" title "$plan"
```

Set `plan` to the file path beforehand. Add a full `commit` per part once ready. Run `python3 -I "$guard" integrate "$plan"` only for authorized changes. Cooperating leads serialize through a Git lock. The helper rechecks the base, titles, file ownership and a clean worktree under the lock, checks the complete patch and stages it without committing. It never pushes. A dirty tree, overlapping edits or changed base require reconciliation. Review shared edits separately. Title checks catch listed terms and common accidental disclosures, not every sensitive fact.

## Check a frozen version

Run `python3 -I "$guard" snapshot`. This hashes HEAD, the index, tracked contents and non-ignored new files. Ignored inputs and external services are outside the snapshot. Unsupported special entries and submodules can prevent verification.

Give the checker the resulting digest in `Snapshot: DIGEST` and one direct acceptance command in `Check: npm test`. Use plain arguments without shell operators. The last command in the checker run must use the full installed path, the digest and those exact arguments.

```text
python3 -I /home/me/.local/share/copse/ensemble-guard.py verify DIGEST -- npm test
```

It checks the snapshot before and after execution. T3 must record a matching command with exit code zero. A static review can still report findings. The UI does not treat prose alone as proof. A successful command cannot guarantee adequate tests. Keep a negative control for critical behavior and try the user journey independently.

## Limits of the helpers

- `ensemble-run.py run -- COMMAND` runs an offline process in a new PID namespace with disposable project writes. Requires Linux, unprivileged user namespaces and Bubblewrap with `--tmp-overlay`. System programs under /usr are visible. Git metadata, common credential paths and host sockets are masked. Use a minimal checkout free of private data. This does not confine the agent itself, enforce resource quotas or protect commands launched outside it.
- `ensemble-run.py pack /absolute/outside.tar -- path1 path2` prepares only selected regular files. Inspect their contents before any separately authorized transfer. Save the printed digest and on every retry use `pack --expect DIGEST /absolute/outside.tar -- path1 path2`. Changed bytes, changed selections and common secret paths are rejected. No archive is sent by this tool.
- Run tests with `python3 -B -m unittest discover -s tools`. Real process isolation tests need a supported Linux environment.
