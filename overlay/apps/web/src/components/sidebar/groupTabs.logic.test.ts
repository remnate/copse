import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { activeGroupTab, groupTabs } from "./groupTabs.logic";

const course: ThreadGroup = { id: "course", name: "Course" };
const laptop: ThreadGroup = { id: "laptop", name: "Laptop" };
const thread = (group: ThreadGroup | null, archivedAt: string | null = null) => ({
  group,
  archivedAt,
});

describe("groupTabs", () => {
  it("lists each group once, by name, whatever the thread order", () => {
    expect(groupTabs([thread(laptop), thread(null), thread(course), thread(laptop)])).toEqual([
      course,
      laptop,
    ]);
  });

  it("puts a group with a pinned thread first", () => {
    const pinned = { ...thread(laptop), pinnedAt: "2026-12-24T00:00:00Z" };
    expect(groupTabs([thread(course), thread(laptop), pinned])).toEqual([laptop, course]);
  });

  it("drops a group whose threads are all archived", () => {
    expect(groupTabs([thread(course, "2026-12-24T00:00:00Z"), thread(laptop)])).toEqual([laptop]);
  });
});

describe("activeGroupTab", () => {
  const tabs = [course, laptop];
  const choice = { groupId: "course", pickedOn: "local:a" };

  it("shows every thread until a tab is picked", () => {
    expect(
      activeGroupTab({ choice: null, tabs, openThreadKey: "local:a", openGroupId: null }),
    ).toBeNull();
  });

  it("keeps the tab on the thread it was picked on, inside its group, and with no thread open", () => {
    expect(activeGroupTab({ choice, tabs, openThreadKey: "local:a", openGroupId: "laptop" })).toBe(
      "course",
    );
    expect(activeGroupTab({ choice, tabs, openThreadKey: "local:b", openGroupId: "course" })).toBe(
      "course",
    );
    expect(activeGroupTab({ choice, tabs, openThreadKey: null, openGroupId: null })).toBe("course");
  });

  it("gives way to a thread opened outside the group", () => {
    expect(
      activeGroupTab({ choice, tabs, openThreadKey: "local:c", openGroupId: "laptop" }),
    ).toBeNull();
    expect(
      activeGroupTab({ choice, tabs, openThreadKey: "local:d", openGroupId: null }),
    ).toBeNull();
  });

  it("gives way when the group no longer exists", () => {
    expect(
      activeGroupTab({ choice, tabs: [laptop], openThreadKey: "local:a", openGroupId: null }),
    ).toBeNull();
  });
});
