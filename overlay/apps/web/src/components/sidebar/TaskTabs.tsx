import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Columns2Icon, MaximizeIcon, MinimizeIcon } from "lucide-react";

import { observeResize } from "~/lib/observeResize";
import { openLinkedThreadRead, openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useLinkedEnvironmentLabel } from "~/state/peerLinks";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TaskStatus } from "./TaskStatus";
import { taskThreadKey } from "./taskNavigation.logic";
import { useTaskNavigation } from "./useTaskNavigation";

function revealCurrentTab(node: HTMLDivElement | null) {
  if (!node) return;
  const reveal = () => node.scrollIntoView({ block: "nearest", inline: "nearest" });
  reveal();
  const viewport = node.closest('[data-slot="scroll-area-viewport"]');
  if (viewport) return observeResize(viewport, reveal);
}

function OpenBeside({
  host,
  target,
  title,
}: {
  host: ScopedThreadRef;
  target: ScopedThreadRef;
  title: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const sameHost = host.environmentId === target.environmentId;
  const label = useLinkedEnvironmentLabel(
    sameHost ? null : host.environmentId,
    target.environmentId,
  );
  // A side pane resolves a local thread ID on its host. Other machines need a peer link.
  if (!sameHost && label === undefined) return null;
  const open = () => {
    if (sameHost) {
      openSideThread({
        panelRef: host,
        threadRef: target,
        intent: "panel",
        navigate: (ref) =>
          void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
      });
    } else if (label !== undefined) {
      openLinkedThreadRead({
        panelRef: host,
        target: { ...target, viaEnvironmentId: host.environmentId, label, title },
        intent: "panel",
        navigate,
      });
    }
  };
  return (
    <SharedTooltipTrigger
      label={gt`Open in side panel`}
      side="bottom"
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Open ${{ title }} in side panel`}
          onClick={open}
        >
          <Columns2Icon aria-hidden />
        </Button>
      }
    />
  );
}

function TaskTab({ host, thread }: { host: ScopedThreadRef; thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const target = scopeThreadRef(thread.environmentId, thread.id);
  const selected = host.environmentId === target.environmentId && host.threadId === target.threadId;
  const title = thread.title.trim() || gt`Untitled thread`;
  return (
    <div
      ref={selected ? revealCurrentTab : undefined}
      className={cn(
        "relative flex h-full max-w-48 shrink-0 items-center border-e border-border/50 pe-1 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground",
        selected &&
          "bg-muted/65 font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground",
      )}
    >
      <SharedTooltipTrigger
        label={title}
        side="bottom"
        render={
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(target)}
            aria-current={selected ? "page" : undefined}
            className="flex h-full min-w-0 items-center gap-1.5 px-2 no-underline outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <TaskStatus threads={[thread]} />
        <span dir={textDirection(title)} className="truncate">
          {title}
        </span>
      </SharedTooltipTrigger>
      {selected ? null : <OpenBeside host={host} target={target} title={title} />}
    </div>
  );
}

export function TaskTabs({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { enabled, focused, toggleFocus, task } = useTaskNavigation(threadRef);
  if (!enabled || !task) return null;
  const focusLabel = focused ? gt`Show all tasks` : gt`Focus on this task`;
  const hasTabs = task.threads.length > 1;
  const title = task.title.trim() || gt`Untitled thread`;
  return (
    <nav
      aria-label={gt`Task chats`}
      className="@container/task-tabs flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-border/65 px-2"
    >
      <SharedTooltipTrigger
        label={title}
        side="bottom"
        render={
          <span
            className={cn(
              "min-w-0 truncate px-1 text-xs text-muted-foreground",
              hasTabs
                ? "hidden max-w-36 shrink-0 border-e border-border/65 pe-3 font-medium @min-[40rem]/task-tabs:block"
                : "flex-1",
            )}
            dir={textDirection(title)}
          />
        }
      >
        {title}
      </SharedTooltipTrigger>
      {hasTabs ? (
        <div className="h-full min-w-0 flex-1">
          <ScrollArea scrollFade="horizontal">
            <div className="flex h-full w-max items-center">
              {task.threads.map((thread) => (
                <TaskTab key={taskThreadKey(thread)} host={threadRef} thread={thread} />
              ))}
            </div>
          </ScrollArea>
        </div>
      ) : null}
      <SharedTooltipTrigger
        label={focusLabel}
        side="bottom"
        render={
          <Button
            size="compact"
            variant={focused ? "secondary" : "ghost-muted"}
            aria-pressed={focused}
            aria-label={focusLabel}
            onClick={toggleFocus}
          >
            {focused ? <MinimizeIcon aria-hidden /> : <MaximizeIcon aria-hidden />}
            <span className="hidden @min-[23rem]/task-tabs:inline">
              {focused ? gt`All tasks` : gt`Focus`}
            </span>
          </Button>
        }
      />
    </nav>
  );
}
