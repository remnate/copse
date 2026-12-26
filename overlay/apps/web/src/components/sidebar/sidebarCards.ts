import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { groupIconColor } from "../../projectIconColors";
import { cn } from "../../lib/utils";
import { sidebarListItemId, type SidebarListItem } from "../Sidebar.logic";

/** Muted enough to sit behind text in either appearance. A group takes one by its id. */
const CARD_COLORS = [
  "rgb(122 184 140)",
  "rgb(212 136 150)",
  "rgb(164 140 214)",
  "rgb(104 184 184)",
  "rgb(214 150 112)",
  "rgb(170 186 116)",
  "rgb(214 178 120)",
  "rgb(96 156 214)",
] as const;

/** The card of threads outside any group. */
export const LOOSE_CARD_COLOR = "rgb(160 175 200)";

function colorSlot(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % CARD_COLORS.length;
}

/**
 * One card color for each group. A group with a colored icon takes that color. The others take one
 * by id, and move on to the next free one while there is any, so two projects do not look alike.
 */
export function groupCardColors(groups: Iterable<ThreadGroup>): ReadonlyMap<string, string> {
  const iconColors = new Map<string, ReturnType<typeof groupIconColor>>();
  for (const { id, icon } of groups) {
    iconColors.set(id, iconColors.get(id) ?? groupIconColor(icon));
  }
  const colors = new Map<string, string>();
  const taken = new Set<number>();
  // Ids in one order, so the colors do not depend on which thread was used last.
  for (const id of [...iconColors.keys()].sort()) {
    const iconColor = iconColors.get(id);
    if (iconColor) {
      colors.set(id, `var(--color-${iconColor}-400)`);
      continue;
    }
    let slot = colorSlot(id);
    if (taken.size === CARD_COLORS.length) taken.clear();
    while (taken.has(slot)) slot = (slot + 1) % CARD_COLORS.length;
    taken.add(slot);
    colors.set(id, CARD_COLORS[slot]!);
  }
  return colors;
}

export interface SidebarCardEdges {
  /** The row opens its card. */
  readonly top: boolean;
  /** The row closes its card. */
  readonly bottom: boolean;
}

/** Whether the sidebar draws cards: only when Pinned or Active lists a group. */
export const listsCards = (items: readonly SidebarListItem[]) =>
  items.some(
    (item) => item.kind === "group" && (item.section === "pinned" || item.section === "active"),
  );

/**
 * The card edges of each row, by list item id. The list stays flat for drag and drop, so a card is
 * a run of rows. A row that is not in the result draws no card: Snoozed and Settled hold threads
 * set aside, and `liftedKey` is the thread being dragged, which leaves its card.
 */
export function sidebarCardEdges(
  items: readonly SidebarListItem[],
  liftedKey: string | null,
): ReadonlyMap<string, SidebarCardEdges> {
  const edges = new Map<string, SidebarCardEdges>();
  if (!listsCards(items)) return edges;
  let run: { readonly card: string; readonly last: string } | null = null;
  const close = () => {
    if (run) edges.set(run.last, { ...edges.get(run.last)!, bottom: true });
    run = null;
  };
  for (const item of items) {
    const id = sidebarListItemId(item);
    if (id === liftedKey && item.kind === "thread") continue;
    let card: string;
    if (item.kind === "marker") {
      if (item.marker !== "loose-header") {
        close();
        continue;
      }
      card = "active:";
    } else {
      if (item.kind === "thread" && item.hidden) continue;
      if (item.section === "snoozed" || item.section === "settled") {
        close();
        continue;
      }
      card = `${item.section}:${item.group ?? ""}`;
    }
    const opens: boolean = run === null || (run as { card: string }).card !== card;
    if (opens) close();
    edges.set(id, { top: opens, bottom: false });
    run = { card, last: id };
  }
  close();
  return edges;
}

/** The classes that paint a row's slice of its card. The color comes from `--sidebar-card-color`. */
export function sidebarCardClassName(options: {
  top?: boolean | undefined;
  bottom?: boolean | undefined;
  /** Makes room above for the end of the previous card. */
  gap?: boolean | undefined;
  loose?: boolean | undefined;
  /** The row left the card: it keeps the card's inset and paints nothing. */
  bare?: boolean | undefined;
  /** The card is being dragged over other rows. */
  lifted?: boolean | undefined;
}): string {
  return cn(
    "sidebar-card",
    options.loose && "sidebar-card-loose",
    options.top && "sidebar-card-top",
    options.gap && "sidebar-card-gap",
    options.bottom && "sidebar-card-bottom",
    options.bare && "sidebar-card-bare",
    options.lifted && "sidebar-card-lifted",
  );
}
