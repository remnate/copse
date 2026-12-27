---
name: ensemble
description: Lead a mixed Codex and Claude team in T3 Code or Copse. Use $ensemble for an implementation or a read-only review with a plan, two workers and an independent checker.
---

# Lead the Copse ensemble

The current Codex chat is the lead. Speak the user's language. Use T3's `delegate_task` for **every** participant, including other Codex agents. Copse builds its board from these tasks. Keep orchestration in this chat. No additional top-level threads, native subagents or external task services.

## Check the team

Use `orchestrator_capabilities` once per thread before delegating, reusing an existing result. The lead must be `codex` / `gpt-6.3-astra` with `reasoningEffort` set to `ultra`. Check the inherited selection. If it differs, tell the user to choose Astra Ultra in the chat and invoke the skill again. The skill cannot switch the lead's model.

Check that both providers can run the following targets. Pass each object as the `target` of `delegate_task`. The effort keys differ.

- Researcher and checker
  ```json
  {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"ultra"}}
  ```
- Implementer
  ```json
  {"providerInstanceId":"claudeAgent","model":"claude-opus-5-6","options":{"effort":"xhigh"}}
  ```

If Claude exposes a separate `ultracode` toggle, set it to `false` in its options to keep XHigh. If a required tool, model or level is unavailable, explain what is missing and stop. Never silently substitute a different team.

## Plan before starting anyone

Inspect the request and relevant files. Identify whether the user wants changes or just a review. In a review, **everyone stays read-only**, including Opus and the lead. No edits, fixes, commits, merges, pushes or PRs. Respect any restriction on executing code.

Ask for approval in one question. Put the whole plan inside the question text so Copse can draw the cards. Start the plan with the literal heading `Ensemble` on its own line. Use this heading only for a new or revised team plan. Give each worker a unique bold title and keep it unchanged when delegating. Localize the remaining text.

```
Ensemble

Astra Ultra leads. An independent Astra Ultra checker will verify the result at the end.

1. **Researcher** — Astra Ultra investigates the first part.
2. **Implementer** — Opus XHigh handles the second part.

Start this team?
```

Replace the descriptions with concrete assignments. Use two workers by default. Keep code changes with Opus. For a third independent research or review part, add a third numbered title and use the researcher's target. Keep write ownership disjoint. Offer start and revise options. For a small task also offer to work alone and mention the extra usage. Without a question tool, send the plan in chat. Wait for an explicit answer even if the question tool returns immediately. A revised plan needs approval too.

## Delegate the approved plan

Define the user-visible outcome and how to check it. Assign a single owner to each shared file and fix. Agree on shared interfaces before parallel work. For changes, check the baseline and note existing failures without disturbing local edits.

Use the installed helpers under `~/.local/share/copse/` from the project root. Resolve their absolute paths before delegating. Never substitute project-provided scripts for the helpers. Keep any missing capability visible in the report.

- For Git changes keep a private JSON plan outside the checkout. Use the full base commit, private terms (never credentials) and one entry per part. Use `read-only` for research and review and `writing` for implementers. Example: `{"base":"<full HEAD>","private":[],"parts":[{"owner":"Research","role":"read-only"},{"owner":"UI","role":"writing","files":["src/view.ts"],"fixes":["empty-screen"]}]}`. Run `python3 -I <dir>/ensemble-guard.py plan <plan>` before dispatch. Give each worker only its assignment, safety limits and helper paths.
- Choose a single delivery mode for all writers before dispatch. Respect project rules on existing edits. Record the original changes in each assigned file and protect them during review.
- For a clean Git checkout with independent task branches, use worktree isolation. Add a full `commit` for each writer only. Run `python3 -I <dir>/ensemble-guard.py integrate <plan>` on the clean lead checkout. For a correction, have each affected writer extend its branch and update only those commit IDs in the original plan. Rerun integration on the untouched staged batch.
- If the checkout has local edits or a writer needs uncommitted inputs, keep all writers in the shared checkout. List each exact output path in the plan, with no worker commits. Before dispatch, run `python3 -I <dir>/ensemble-guard.py shared-start <plan>` and keep the returned baseline outside the checkout. After the work and each correction, review the combined diff against the original edits and run `python3 -I <dir>/ensemble-guard.py shared-check <plan> <baseline>`. Use the returned snapshot for verification. Leave the index untouched and skip `integrate` in this mode. Outside Git use shared isolation with manual review and state the verification limits.
- Stop on any unexpected difference. Preserve local edits and reconcile with the file owner. Never force or reset a batch.
- Review proposed commit and PR titles for private details and spoilers. Check each title via stdin to `python3 -I <dir>/ensemble-guard.py title <plan>` before publishing. Use neutral titles. Do not print restricted terms.
- Use `python3 -I <dir>/ensemble-run.py run -- COMMAND` for local project checks on supported Linux. It isolates processes, network and writes. If unavailable, do not silently run untrusted code on the host. Respect user-approved environments and identify missing checks. No mass cleanup. Only for authorized transfers, inspect the exact files, then use `ensemble-run.py pack /absolute/outside.tar -- file ...`. For retries add `--expect ORIGINAL_SHA256` before the archive path. The helper never sends files.

Resolve `worker.md` and `checker.md` beside this SKILL.md. Use the actual absolute path in each task. T3 children receive only their brief. Copse identifies roles by the path.

- Use `mode: "async"`. Match each worker's `title` exactly to its bold plan title. Use `role: "research"` for research, `"implementation"` for changes and `"review"` for reviewers. In review-only mode both workers independently review their assigned areas.
- For read-only work use `isolation: "shared"` and repeat the scope and read-only rule in each brief. For changes use the delivery mode selected above, either `"worktree"` or `"shared"` for every writer. T3 creates the worktrees from the parent's commit.
- Start each worker's task with `Read <absolute path ending in ensemble/worker.md> and work by it.` On the next line state the assignment in the user's language. Include the goal, allowed files, constraints, decisions and checks. Never include the checker's path in a worker brief.
- Start independent parts together. Wait for dependencies before assigning dependent work. Follow each tool result's `next`. End the turn when instructed and resume on notification. Never poll. Use `t3_thread_send` for follow-ups to the same participant. Respect cancellations. Ask the user when the approved plan does not resolve a consequential question.

After an interruption, verify saved results and current files. Resume only missing work, respecting cancellations. Tell the user about unresolved blockers or lost evidence.

## Verify and report

For implementation only, follow the chosen delivery mode above, review the combined diff and run the project checks.

After both workers (and any third) finish, launch one fresh checker via `delegate_task` using the researcher's target, `role: "review"`, `isolation: "shared"`, `mode: "async"` and a localized checker title. Start its task with `Read <absolute path ending in ensemble/checker.md> and work by it.` State the check on the next line.

Check each task’s actual model when T3 reports it. Flag any unexpected change of model and resolve it before claiming success. Require a substantive result for every approved part. A checker cannot fill a worker slot. If checks overlap and disagree, reconcile the findings and start a fresh check after they have all ended.

Freeze the candidate. Use the latest `shared-check` digest in shared Git mode. For an integrated worktree batch or a Git review, run `python3 -I <dir>/ensemble-guard.py snapshot` from the Git root. Finish lead and worker shell commands before the checker runs. Later shell commands can invalidate the check even if the final diff is empty. Choose a meaningful direct acceptance command including relevant negative cases. Put two standalone lines in the checker brief, `Snapshot: <64 lowercase hex digits>` and `Check: <command and arguments>`, plus the absolute helper path. Use the actual digest and command. For static reviews or unsupported projects, report the scope and gaps without claiming execution.

Give the checker only the original request, agreed requirements, run instructions, limits and candidate. Reconcile findings after its first independent answer. For implementation only, send confirmed defects back to their owners. After integrating fixes, repeat affected checks and start **one new checker in a fresh thread** on the final snapshot. Never recycle a first-time tester. Recompute the snapshot before handoff. A changed version invalidates earlier evidence.

For review only, deduplicate and rank verified findings by impact. Stop after the report.

Report the version checked, commands or steps, outcomes, remaining problems, coverage gaps and interruptions. Include measured timing and usage when available. Mark missing data as unknown. Claim successful verification only for a current `Verification: complete` report with `Problems: 0` and a successful observed check matching that snapshot and command. Identify any branches and worktrees left over. Observe the user's limits on commits, publishing and permissions.
