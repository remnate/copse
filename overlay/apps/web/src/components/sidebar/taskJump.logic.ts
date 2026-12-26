import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadTitleMatchesQuery } from "@t3tools/client-runtime/state/thread-search";
import {
  resolveThreadRequest,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";

import { taskThreadKey } from "./taskNavigation.logic";

type JumpThread = ThreadListStatusInput &
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "title" | "branch" | "group" | "updatedAt" | "lastVisitedAt" | "opens"
  >;

export function taskJumpOrder(threads: readonly JumpThread[], visits: readonly string[]) {
  const rank = new Map(visits.map((key, index) => [key, index]));
  return threads
    .map((thread) => {
      const key = taskThreadKey(thread);
      return {
        key,
        needsInput: resolveThreadRequest(thread) !== null,
        visit: rank.get(key) ?? visits.length,
        opened:
          thread.opens?.openedAt ?? (thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : 0),
        updated: thread.updatedAt,
      };
    })
    .sort(
      (a, b) =>
        Number(b.needsInput) - Number(a.needsInput) ||
        a.visit - b.visit ||
        b.opened - a.opened ||
        b.updated.localeCompare(a.updated),
    )
    .map((entry) => entry.key);
}

export function taskJumpResults<T extends JumpThread>(
  order: readonly string[],
  threads: readonly T[],
  query: string,
  projectName: (thread: T) => string,
) {
  const byKey = new Map(threads.map((thread) => [taskThreadKey(thread), thread]));
  const recent = query.trim() === "";
  const results: T[] = [];
  for (const key of order) {
    const thread = byKey.get(key);
    if (!thread) continue;
    if (
      !recent &&
      !threadTitleMatchesQuery(
        [thread.title, projectName(thread), thread.group?.name, thread.branch].join(" "),
        query,
      )
    )
      continue;
    results.push(thread);
    if (recent && results.length === 6) break;
  }
  return results;
}
