import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  currentTask,
  isSingleChat,
  resumeTask,
  selectableTaskRows,
  taskProjects,
  taskThreadKey,
} from "./taskNavigation.logic";

const group = { id: "navigation", name: "Navigation" };
const remote = EnvironmentId.make("remote");
const chat = (id: string, options: ThreadFixtureOverrides = {}) =>
  makeThreadFixture({ id: ThreadId.make(id), title: id, branch: "main", ...options });

describe("taskProjects", () => {
  it("keeps unrelated chats on the same branch separate, but groups an isolated checkout", () => {
    const main = chat("main");
    const other = chat("other");
    const worktreePath = "/repo/.worktrees/ui";
    const design = chat("design", { worktreePath });
    const review = chat("review", { worktreePath });
    const roots = [main, other, design, review];
    const projects = taskProjects(roots, roots);

    expect(projects[0]?.tasks).toHaveLength(3);
    expect(currentTask(projects, taskThreadKey(main))?.threads).toEqual([main]);
    expect(currentTask(projects, taskThreadKey(review))?.threads).toEqual([design, review]);
  });

  it("honors explicit groups across worktrees without combining projects or machines", () => {
    const a = chat("a", { group, worktreePath: "/one" });
    const b = chat("b", { group, worktreePath: "/two", branch: "fix/tabs" });
    const remoteA = chat("a", { group, environmentId: remote, worktreePath: "/one" });
    const elsewhere = chat("c", { group, projectId: ProjectId.make("other") });
    const roots = [b, a, remoteA, elsewhere];
    const projects = taskProjects(roots, roots);

    expect(projects).toHaveLength(3);
    const local = currentTask(projects, taskThreadKey(a));
    expect(local?.title).toBe(group.name);
    expect(local?.branch).toBeNull();
    expect(local?.threads).toEqual([a, b]);
    expect(currentTask(projects, taskThreadKey(remoteA))?.threads).toEqual([remoteA]);
    expect(currentTask(projects, taskThreadKey(elsewhere))?.threads).toEqual([elsewhere]);
  });

  it("follows nested subagents and remote delegations while a fork stays independent", () => {
    const lead = chat("lead");
    const lineage = {
      rootThreadId: lead.id,
      parentThreadId: lead.id,
      relationshipToParent: "subagent" as const,
    };
    const child = chat("child", { lineage });
    const nested = chat("nested", { lineage: { ...lineage, parentThreadId: child.id } });
    const delegated = chat("lead", {
      environmentId: remote,
      delegatedFrom: { environmentId: lead.environmentId, threadId: lead.id, title: lead.title },
    });
    const fork = chat("fork", { lineage: { ...lineage, relationshipToParent: "fork" } });
    const projects = taskProjects([lead, fork], [nested, child, fork, delegated, lead]);
    const task = currentTask(projects, taskThreadKey(lead));
    expect(task?.threads).toHaveLength(4);
    // A parent that has children stays in place and must not acquire a second title row.
    expect(isSingleChat(task!)).toBe(true);
    expect(selectableTaskRows(task!, null)).toEqual([lead]);
    expect(currentTask(projects, taskThreadKey(nested))).toBe(task);
    expect(currentTask(projects, taskThreadKey(delegated))).toBe(task);
    expect(currentTask(projects, taskThreadKey(fork))?.threads).toEqual([fork]);
  });
});

it("resumes the last reachable chat in this task and falls back to a root after stale visits", () => {
  const lead = chat("lead", { group });
  const peer = chat("peer", { group });
  const other = chat("other");
  const archived = chat("archived", {
    lineage: { parentThreadId: lead.id, rootThreadId: lead.id, relationshipToParent: "subagent" },
    archivedAt: "2026-01-02T00:00:00Z",
  });
  const projects = taskProjects([lead, peer, other], [lead, peer, other, archived]);
  const task = currentTask(projects, taskThreadKey(lead))!;
  const stale = [taskThreadKey(archived), taskThreadKey(other)];
  expect(resumeTask(task, [...stale, taskThreadKey(peer), taskThreadKey(lead)])).toBe(peer);
  expect(resumeTask(task, stale)).toBe(lead);
});

it("selects only rendered task members in their visual order and skips nested agents", () => {
  const a = chat("a", { group });
  const b = chat("b", { group });
  const child = chat("child", {
    lineage: { parentThreadId: a.id, rootThreadId: a.id, relationshipToParent: "subagent" },
  });
  const task = taskProjects([b, a], [b, child, a])[0]!.tasks[0]!;
  expect(selectableTaskRows(task, null)).toEqual([]);
  expect(selectableTaskRows(task, task)).toEqual([a, b]);
});
