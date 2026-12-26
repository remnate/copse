import { describe, expect, it } from "vite-plus/test";
import { resolveSidebarDropTarget, type SidebarListItem } from "../Sidebar.logic";
import { groupCardColors, sidebarCardEdges } from "./sidebarCards";

const heading = (
  group: string,
  section: "pinned" | "active" | "settled" = "active",
): SidebarListItem => ({ kind: "group", key: `group:${section}:${group}`, section, group });
const row = (
  key: string,
  group?: string,
  section: "pinned" | "active" | "working" | "settled" = "active",
): SidebarListItem => ({ kind: "thread", key, section, ...(group ? { group } : {}) });
const marker = (name: Extract<SidebarListItem, { kind: "marker" }>["marker"]): SidebarListItem => ({
  kind: "marker",
  marker: name,
});

const list: readonly SidebarListItem[] = [
  marker("pinned-header"),
  heading("site", "pinned"),
  row("s1", "site", "pinned"),
  row("s2", "site", "pinned"),
  marker("pinned-divider"),
  marker("active-placeholder"),
  heading("laptop"),
  row("l1", "laptop"),
  marker("loose-header"),
  row("a"),
  row("b"),
  marker("working-header"),
  row("w", undefined, "working"),
  marker("settled-header"),
  marker("settled-placeholder"),
  heading("old", "settled"),
  row("o", "old", "settled"),
];

const drawn = (items: readonly SidebarListItem[], lifted: string | null = null) =>
  [...sidebarCardEdges(items, lifted)].map(
    ([id, edges]) => `${id}${edges.top ? " top" : ""}${edges.bottom ? " bottom" : ""}`,
  );

describe("sidebarCardEdges", () => {
  it("gives each group, the ungrouped threads and the working ones a card of their own", () => {
    expect(drawn(list)).toEqual([
      "group:pinned:site top",
      "s1",
      "s2 bottom",
      "group:active:laptop top",
      "l1 bottom",
      "sidebar-marker-loose-header top",
      "a",
      "b bottom",
      "w top bottom",
    ]);
  });

  it("closes the card above a dragged last row", () => {
    expect(drawn(list, "l1")).toContain("group:active:laptop top bottom");
    expect(drawn(list, "b")).toContain("a bottom");
    expect(drawn(list, "b")).not.toContain("b bottom");
  });

  it("makes a collapsed group's heading the whole card", () => {
    const collapsed = list.map((item) =>
      item.kind === "thread" && item.group === "site" ? { ...item, hidden: true as const } : item,
    );
    expect(drawn(collapsed)[0]).toBe("group:pinned:site top bottom");
  });

  it("draws no cards without a group in Pinned or Active", () => {
    expect(
      drawn([row("a"), row("b"), marker("settled-header"), heading("old", "settled")]),
    ).toEqual([]);
  });
});

describe("groupCardColors", () => {
  const group = (id: string) => ({ id, name: id });

  it("keeps a group's color whatever order the groups come in", () => {
    const ids = ["site", "laptop", "molokobot"];
    const colors = groupCardColors(ids.map(group));
    expect(new Set(colors.values()).size).toBe(3);
    expect([...groupCardColors(ids.toReversed().map(group))].sort()).toEqual([...colors].sort());
  });

  it("repeats a color only when all are taken", () => {
    const colors = groupCardColors(Array.from({ length: 8 }, (_, index) => group(`g${index}`)));
    expect(new Set(colors.values()).size).toBe(8);
    expect(groupCardColors(Array.from({ length: 20 }, (_, index) => group(`g${index}`))).size).toBe(
      20,
    );
  });
});

describe("the heading of ungrouped threads in a drag", () => {
  it("is a place to leave a group", () => {
    const target = resolveSidebarDropTarget(list, "l1", "sidebar-marker-loose-header");
    expect(target).toMatchObject({ section: "active", group: null });
    expect(target?.activeOrder).toEqual(["l1", "a", "b"]);
  });

  it("does not move the first ungrouped thread dropped on it", () => {
    expect(resolveSidebarDropTarget(list, "a", "sidebar-marker-loose-header")).toMatchObject({
      group: null,
      stays: true,
    });
  });

  it("does not stop a reorder below it", () => {
    expect(resolveSidebarDropTarget(list, "b", "a")?.activeOrder).toEqual(["l1", "b", "a"]);
  });
});
