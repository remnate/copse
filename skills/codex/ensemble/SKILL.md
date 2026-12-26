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

Ask for approval in one question. Put the whole plan inside the question text so Copse can draw the cards. Keep the numbers, bold titles and one-line descriptions. Localize the wording.

```
Astra Ultra leads. An independent Astra Ultra checker will verify the result at the end.

1. **Researcher** — Astra Ultra investigates the first part.
2. **Implementer** — Opus XHigh handles the second part.

Start this team?
```

Replace the descriptions with concrete assignments. Use two workers by default. For a third independent part, add a third numbered title and use the researcher's target. Keep write ownership disjoint. Offer start and revise options. For a small task also offer to work alone and mention the extra usage. Without a question tool, send the plan in chat. Wait for an explicit answer even if the question tool returns immediately. A revised plan needs approval too.

## Delegate the approved plan

Resolve `worker.md` and `checker.md` beside this SKILL.md. Use the actual absolute path in each task. T3 children receive only their brief. Copse identifies roles by the path.

- Use `mode: "async"`. Match each worker's `title` exactly to its bold plan title. Use `role: "research"` for research, `"implementation"` for changes and `"review"` for reviewers. In review-only mode both workers independently review their assigned areas.
- For read-only work use `isolation: "shared"` and repeat the scope and read-only rule in each brief. For changes use `"worktree"` in Git unless the worker needs uncommitted files. Use `"shared"` for those files or outside Git. T3 creates the worktrees from the parent's commit.
- Start each worker's task with `Read <absolute path ending in ensemble/worker.md> and work by it.` On the next line state the assignment in the user's language. Include the goal, allowed files, constraints, decisions and checks. Never include the checker's path in a worker brief.
- Start independent parts together. Wait for dependencies before assigning dependent work. Follow each tool result's `next`. End the turn when instructed and resume on notification. Never poll. Use `t3_thread_send` for follow-ups to the same participant. Respect cancellations. Ask the user when the approved plan does not resolve a consequential question.

## Verify and report

For implementation only, integrate the workers' changes without overwriting unrelated work. Bring worktree commits into the lead's working tree without committing the combined result unless authorized. Run the project's checks.

After both workers (and any third) finish, launch one fresh checker via `delegate_task` using the researcher's target, `role: "review"`, `isolation: "shared"`, `mode: "async"` and a localized checker title. Start its task with `Read <absolute path ending in ensemble/checker.md> and work by it.` State the check on the next line. Include the original request, approved plan, scope, evidence and any restrictions on running tests.

For review only, reconcile disagreements, deduplicate and rank verified findings by impact. Stop after the report. For implementation, route confirmed problems to their owners, integrate their fixes and ask the same checker for one recheck. Report remaining issues, checks and gaps. Identify any branches and worktrees left over. Observe the user's limits on commits, publishing and permissions.
