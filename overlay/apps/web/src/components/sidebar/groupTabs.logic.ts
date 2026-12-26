import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

interface TabThread {
  readonly archivedAt: string | null;
  readonly pinnedAt?: string | null | undefined;
  readonly group?: ThreadGroup | null | undefined;
}

/** The tab the user picked, and the thread that was open when they picked it. */
export interface GroupTabChoice {
  readonly groupId: string;
  readonly pickedOn: string | null;
}

/** One tab per group that still has a thread outside the archive: pinned groups first, then by name. */
export function groupTabs(threads: readonly TabThread[]): readonly ThreadGroup[] {
  const listed = threads.filter((thread) => thread.archivedAt === null);
  return [...threadGroups(listed).values()]
    .flatMap((members) => {
      const group = members[0]?.group;
      return group ? [{ group, pinned: members.some((thread) => thread.pinnedAt != null) }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        a.group.name.localeCompare(b.group.name) ||
        a.group.id.localeCompare(b.group.id),
    )
    .map(({ group }) => group);
}

/**
 * The group the sidebar shows, or null for every thread. A tab gives way when its group is gone
 * and when the user opens a thread outside it, so the open thread is always listed.
 */
export function activeGroupTab(input: {
  readonly choice: GroupTabChoice | null;
  readonly tabs: readonly ThreadGroup[];
  readonly openThreadKey: string | null;
  readonly openGroupId: string | null;
}): string | null {
  const { choice, tabs, openThreadKey, openGroupId } = input;
  if (choice === null || !tabs.some((tab) => tab.id === choice.groupId)) return null;
  const stays =
    openThreadKey === null || openThreadKey === choice.pickedOn || openGroupId === choice.groupId;
  return stays ? choice.groupId : null;
}
