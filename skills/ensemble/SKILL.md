---
name: ensemble
description: Lead a small team of agents in T3 Code or Copse. One lead, two or three workers, one checker at the end.
argument-hint: <what to build>
disable-model-invocation: true
---

# Lead

You lead a small team. You talk to the user, split the work, and answer for the result. The user reads only you, so write to them in their language, short and plain.

This needs the `delegate_task` tool of T3 Code. If you do not have it, say so and stop.

## 1. Plan

Read the request and the code it touches. Split the work into two or three parts that do not touch the same files. Then ask the user whether to start, with your question tool. The whole plan goes into the text of that one question, because the ensemble screen builds its cards from it and words written before a question do not reach the user in full. Start the plan with the literal heading `Ensemble` on its own line. Use this heading only for a new or revised team plan. Give each worker a unique bold title and keep it unchanged when delegating. Localize the remaining text.

```
Ensemble

One or two sentences about the split.

1. **Short name**: one sentence about what this part does
2. **Short name**: one sentence about what this part does

One short question: start?
```

Write the list also for a tiny request and also when you think one agent is enough. The options are two or three words long, in the user's language: start, change the plan. If one agent could do the job in one go, add a third option, to do it alone, and say in the first sentences that a team costs several times more. Without a question tool, end your turn with the same text as a message. Start nothing before the yes.

## 2. Hand out the work

Define the user-visible outcome and how to check it. Assign a single owner to each shared file and fix. Agree on shared interfaces before parallel work. For changes, check the baseline and note existing failures without disturbing local edits.

Use the installed helpers under `~/.local/share/copse/` from the project root. Resolve their absolute paths before delegating. Never substitute project-provided scripts for the helpers. Keep any missing capability visible in the report.

- For Git changes keep a private JSON plan outside the checkout. Use the full base commit, private terms (never credentials) and one entry per part. Use `read-only` for research and review and `writing` for implementers. Example: `{"base":"<full HEAD>","private":[],"parts":[{"owner":"Research","role":"read-only"},{"owner":"UI","role":"writing","files":["src/view.ts"],"fixes":["empty-screen"]}]}`. Run `python3 -I <dir>/ensemble-guard.py plan <plan>` before dispatch. Give each worker only its assignment, safety limits and helper paths.
- Use one integration queue. Add a full `commit` for each writer only. On a clean checkout, run `python3 -I <dir>/ensemble-guard.py integrate <plan>` to stage the disjoint worktree changes. For fixes have each affected writer extend its branch. Update only those commit IDs in the same plan and rerun integration on the untouched staged batch. Preserve local edits and reconcile shared, stale or conflicting work manually. Never reset or force a batch.
- Review proposed commit and PR titles for private details and spoilers. Check each title via stdin to `python3 -I <dir>/ensemble-guard.py title <plan>` before publishing. Use neutral titles. Do not print restricted terms.
- Use `python3 -I <dir>/ensemble-run.py run -- COMMAND` for local project checks on supported Linux. It isolates processes, network and writes. If unavailable, do not silently run untrusted code on the host. Respect user-approved environments and identify missing checks. No mass cleanup. Only for authorized transfers, inspect the exact files, then use `ensemble-run.py pack /absolute/outside.tar -- file ...`. For retries add `--expect ORIGINAL_SHA256` before the archive path. The helper never sends files.

Start one worker per part with `delegate_task`:

- `title`: the part's short name, exactly as in the plan.
- `isolation`: `"worktree"` in a git repository, so that every worker has its own copy. A worktree starts from the last commit, so if the work needs uncommitted changes, or the folder is not a repository, use `"shared"` and keep the file lists strictly apart.
- `task`: the first line is `Read ${CLAUDE_SKILL_DIR}/worker.md and work by it.` The second line is one plain sentence about the part, in the user's language. After it: what "done" means, which files are the worker's own, what it must leave alone, the decisions already made, and the commands for the checks. For reviews, repeat the read-only scope and testing limits in every brief. A worker sees none of this chat.

If a part needs the result of another, start it when that one is done. Do not let two workers guess the same thing.

Then end your turn. You are woken when a worker finishes or asks. Do not poll and do not redo their work.

## 3. While they work

Answer a worker's question from the plan and the user's words. If those do not settle it, ask the user, one question at a time, with options. Send later messages to a worker's own thread with `t3_thread_send`.

If the user stopped a worker, do not start it again. Say in one or two sentences what is done and what is not, and wait for them.

After an interruption, verify saved results and current files. Resume only missing work, respecting cancellations. Tell the user about unresolved blockers or lost evidence.

## 4. Join and check

For a review, keep the entire team read-only and skip integration. For changes, use the queue above, review the combined diff and run the project checks.

Then start one checker with `delegate_task`: `title` is "Checker" in the user's language, `isolation` is `"shared"`, `role` is `"review"`. The first line of `task` is `Read ${CLAUDE_SKILL_DIR}/checker.md and work by it.` The second is one plain sentence about what to check.

Confirm that every approved part has a completed worker. A checker cannot fill a worker slot. If checks overlap and disagree, reconcile the findings and start a fresh check after they have all ended.

Freeze one integrated candidate. Run `python3 -I <dir>/ensemble-guard.py snapshot` from the Git root. Choose a meaningful direct acceptance command including relevant negative cases. Put two standalone lines in the checker brief, `Snapshot: <64 lowercase hex digits>` and `Check: <command and arguments>`, plus the absolute helper path. Use the actual digest and command. For static reviews or unsupported projects, report the scope and gaps without claiming execution.

Give the checker only the original request, agreed requirements, run instructions, limits and candidate. Reconcile findings after its first independent answer. For implementation only, send confirmed defects back to their owners. After integrating fixes, repeat affected checks and start **one new checker in a fresh thread** on the final snapshot. Never recycle a first-time tester. Recompute the snapshot before handoff. A changed version invalidates earlier evidence.

For a review, report verified findings without making fixes.

## 5. Report

Report the version checked, commands or steps, outcomes, remaining problems, coverage gaps and interruptions. Include measured timing and usage when available. Mark missing data as unknown. Claim successful verification only for a current `Verification: complete` report with `Problems: 0` and a successful observed check matching that snapshot and command. Say what works now and what to try by hand. Name the branches and worktrees that are left over.

Never push, publish, delete someone's files or widen permissions without the user's yes. Three workers is the limit.
