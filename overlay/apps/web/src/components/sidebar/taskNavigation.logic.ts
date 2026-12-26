import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

type Thread = EnvironmentThreadShell;
export const taskThreadKey = (t: Pick<Thread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(t.environmentId, t.id));

export interface NavigationTask {
  readonly key: string;
  readonly title: string;
  readonly branch: string | null;
  readonly roots: readonly Thread[];
  readonly threads: readonly Thread[];
}

export interface TaskProject {
  readonly key: string;
  readonly tasks: readonly NavigationTask[];
}

// A branch like "main" can have many unrelated chats. Only an explicit group or
// a shared, isolated worktree joins independent roots within one project.
function taskIdentity(thread: Thread) {
  return thread.group
    ? "group:" + thread.group.id
    : thread.worktreePath
      ? "worktree:" + thread.worktreePath
      : "thread:" + thread.id;
}

function parentKey(t: Thread) {
  if (!isListedThreadLineage(t.lineage)) {
    const parent = t.lineage.parentThreadId;
    return parent === null ? null : scopedThreadKey(scopeThreadRef(t.environmentId, parent));
  }
  return t.delegatedFrom ? scopedThreadKey(t.delegatedFrom) : null;
}

function byCreation(a: Thread, b: Thread) {
  return a.createdAt.localeCompare(b.createdAt) || taskThreadKey(a).localeCompare(taskThreadKey(b));
}

/** Roots already passed visibility, scope and shelf filters. Only include descendants
 * reachable from those roots. A fork remains its own task. */
export function taskProjects(roots: readonly Thread[], shells: readonly Thread[]): TaskProject[] {
  const projects = new Map<string, Map<string, Thread[]>>();
  const seen = new Set<string>();
  for (const thread of roots) {
    const project = thread.environmentId + ":" + thread.projectId;
    const tasks = projects.get(project) ?? new Map<string, Thread[]>();
    projects.set(project, tasks);
    const key = taskIdentity(thread);
    const group = tasks.get(key) ?? [];
    group.push(thread);
    tasks.set(key, group);
    seen.add(taskThreadKey(thread));
  }
  const children = new Map<string, Thread[]>();
  for (const thread of shells) {
    if (thread.archivedAt !== null || thread.deletedAt != null || seen.has(taskThreadKey(thread)))
      continue;
    const key = parentKey(thread);
    if (!key) continue;
    const list = children.get(key) ?? [];
    list.push(thread);
    children.set(key, list);
  }
  // Keep a stable order even while agents send updates or finish.
  return Array.from(projects, ([project, groups]) => {
    const tasks = Array.from(groups, ([id, members]) => {
      const threads = members.toSorted(byCreation);
      const first = threads[0]!;
      const title =
        first.group?.name ??
        (threads.length > 1 && first.worktreePath ? first.branch || first.title : first.title);
      const branch =
        first.branch !== title && threads.every((t) => t.branch === first.branch)
          ? first.branch
          : null;
      for (const parent of threads) {
        const group = children.get(taskThreadKey(parent));
        if (!group) continue;
        for (const child of group.toSorted(byCreation)) {
          const key = taskThreadKey(child);
          if (seen.has(key)) continue;
          seen.add(key);
          threads.push(child);
        }
      }
      return { key: JSON.stringify([project, id]), title, branch, roots: members, threads };
    });
    return { key: project, tasks };
  });
}

export function currentTask(projects: readonly TaskProject[], threadKey: string | null) {
  if (threadKey === null) return null;
  for (const project of projects) {
    for (const task of project.tasks) {
      if (task.threads.some((t) => taskThreadKey(t) === threadKey)) return task;
    }
  }
  return null;
}

/** A stale visit must never reopen a chat that's now archived, parked or in a different task. */
export function resumeTask(task: NavigationTask, visits: readonly string[]) {
  const index = new Map(task.threads.map((t) => [taskThreadKey(t), t]));
  for (const key of visits) {
    const thread = index.get(key);
    if (thread) return thread;
  }
  return task.roots[0]!;
}

export function isSingleChat(task: NavigationTask) {
  return task.threads.length === 1 && !task.roots[0]?.group;
}

/** Range and sweep actions must never reach a hidden or read-only child. */
export function selectableTaskRows(task: NavigationTask, selected: NavigationTask | null) {
  if (isSingleChat(task)) return task.roots;
  if (task !== selected) return [];
  return task.threads.slice(0, task.roots.length);
}
