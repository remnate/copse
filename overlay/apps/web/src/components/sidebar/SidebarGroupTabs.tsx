import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";
import { Rows2Icon, Rows3Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { localSidebarRowLayoutSetAt } from "../../hooks/useDefaultTheme";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { activeGroupTab, groupTabs, type GroupTabChoice } from "./groupTabs.logic";
import { isDefaultSidebarRowLayout, resolveSidebarRowLayout } from "./sidebarRowLayout";

/**
 * One line per thread: its title and its status or age. They sit on the top line, which a card
 * draws even when it is empty: on the middle line they would leave a gap above every title.
 */
const COMPACT_ROW_LAYOUT = {
  top: ["title", "spacer", "time"],
  middle: [],
  bottom: [],
  hidden: [
    "agents",
    "projectIcon",
    "projectName",
    "environment:wide",
    "terminals",
    "subagents",
    "pullRequest",
    "issues",
    "branch:wide",
  ],
};

/** The tabs under the thread list: every thread, or one group. */
export function useSidebarGroupTabs(
  threads: readonly EnvironmentThreadShell[],
  openThreadKey: string | null,
) {
  const [choice, setChoice] = useState<GroupTabChoice | null>(null);
  const tabs = groupTabs(threads);
  const openThread =
    choice === null || openThreadKey === null
      ? undefined
      : threads.find(
          (thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === openThreadKey,
        );
  const openGroupId = openThread?.group?.id ?? null;
  const activeId = activeGroupTab({ choice, tabs, openThreadKey, openGroupId });
  // A tab that gave way stays closed: going back to its group later must not reopen it.
  if (choice !== null && activeId === null) setChoice(null);
  // Once the user has moved into the group, the thread they came from is outside like any other.
  else if (choice?.pickedOn != null && openGroupId === choice.groupId) {
    setChoice({ groupId: choice.groupId, pickedOn: null });
  }
  return {
    tabs,
    activeId,
    pick: (groupId: string | null) =>
      setChoice(groupId === null ? null : { groupId, pickedOn: openThreadKey }),
  };
}

export function SidebarGroupTabs({
  tabs,
  activeId,
  onPick,
}: {
  readonly tabs: readonly ThreadGroup[];
  readonly activeId: string | null;
  readonly onPick: (groupId: string | null) => void;
}) {
  const gt = useGT();
  if (tabs.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={gt`Thread groups`}
      className="flex shrink-0 flex-wrap items-center gap-1 px-2 pt-1.5"
    >
      <GroupTab active={activeId === null} onClick={() => onPick(null)}>
        {gt({ context: "thread group tabs" })`All`}
      </GroupTab>
      {tabs.map((tab) => (
        <SharedTooltipTrigger
          key={tab.id}
          label={tab.name}
          render={
            <GroupTab
              active={tab.id === activeId}
              label={tab.name}
              onClick={() => onPick(tab.id === activeId ? null : tab.id)}
            />
          }
        >
          <ThreadGroupIcon icon={tab.icon} className="size-4 shrink-0" />
        </SharedTooltipTrigger>
      ))}
      <CompactRowsToggle />
    </div>
  );
}

/** Switches between the default rows and one-line rows. Hidden for rows arranged in Settings. */
function CompactRowsToggle() {
  const gt = useGT();
  const layout = resolveSidebarRowLayout(
    useClientSettings((settings) => settings.sidebarRowLayout),
  );
  const compact = isDefaultSidebarRowLayout(layout, COMPACT_ROW_LAYOUT);
  if (!compact && !isDefaultSidebarRowLayout(layout)) return null;
  const label = compact
    ? gt({ context: "thread list" })`Detailed rows`
    : gt({ context: "thread list" })`Compact rows`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <GroupTab
          className="ml-auto"
          label={label}
          onClick={() =>
            updateClientSettings({
              sidebarRowLayout: compact ? {} : COMPACT_ROW_LAYOUT,
              sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt(),
            })
          }
        />
      }
    >
      {compact ? (
        <Rows2Icon aria-hidden className="size-4" />
      ) : (
        <Rows3Icon aria-hidden className="size-4" />
      )}
    </SharedTooltipTrigger>
  );
}

function GroupTab({
  active,
  label,
  className,
  children,
  ...rest
}: {
  /** Left out for a plain button. */
  readonly active?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly onClick: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      {...rest}
      className={cn(
        "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-1.5 text-xs text-sidebar-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active && "bg-sidebar-row-selected font-medium text-sidebar-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}
