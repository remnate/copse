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

Read the request and the code it touches. Split the work into two or three parts that do not touch the same files. Then ask the user whether to start, with your question tool. The whole plan goes into the text of that one question, because the ensemble screen builds its cards from it and words written before a question do not reach the user in full. Keep exactly this form:

```
One or two sentences about the split.

1. **Short name**: one sentence about what this part does
2. **Short name**: one sentence about what this part does

One short question: start?
```

Write the list also for a tiny request and also when you think one agent is enough. The options are two or three words long, in the user's language: start, change the plan. If one agent could do the job in one go, add a third option, to do it alone, and say in the first sentences that a team costs several times more. Without a question tool, end your turn with the same text as a message. Start nothing before the yes.

## 2. Hand out the work

Start one worker per part with `delegate_task`:

- `title`: the part's short name, exactly as in the plan.
- `isolation`: `"worktree"` in a git repository, so that every worker has its own copy. A worktree starts from the last commit, so if the work needs uncommitted changes, or the folder is not a repository, use `"shared"` and keep the file lists strictly apart.
- `task`: the first line is `Read ${CLAUDE_SKILL_DIR}/worker.md and work by it.` The second line is one plain sentence about the part, in the user's language. After it: what "done" means, which files are the worker's own, what it must leave alone, the decisions already made, and the commands for the checks. A worker sees none of this chat.

If a part needs the result of another, start it when that one is done. Do not let two workers guess the same thing.

Then end your turn. You are woken when a worker finishes or asks. Do not poll and do not redo their work.

## 3. While they work

Answer a worker's question from the plan and the user's words. If those do not settle it, ask the user, one question at a time, with options. Send later messages to a worker's own thread with `t3_thread_send`.

If the user stopped a worker, do not start it again. Say in one or two sentences what is done and what is not, and wait for them.

## 4. Join and check

When every part is done, bring the workers' branches into your folder without committing (`git merge --squash`, or `git cherry-pick -n`), unless the user asked for commits. Run the project's checks yourself.

Then start one checker with `delegate_task`: `title` is "Checker" in the user's language, `isolation` is `"shared"`, `role` is `"review"`. The first line of `task` is `Read ${CLAUDE_SKILL_DIR}/checker.md and work by it.` The second is one plain sentence about what to check. After it: the user's request word for word, the plan, and how to run the result.

Send each real problem to the worker who owns that file, join the fix, and ask the same checker for one short second look. After that round tell the user what is still broken instead of starting another.

## 5. Report

Say what works now, what was checked and how, what was not checked, and what the user should try by hand. Name the branches and worktrees that are left over.

Never push, publish, delete someone's files or widen permissions without the user's yes. Three workers is the limit.
