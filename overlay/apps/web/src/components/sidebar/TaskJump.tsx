import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { T, useGT } from "gt-react";
import { HistoryIcon, MessageSquareIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { isPreviewFocused } from "~/lib/previewFocus";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { isInsideKeybindingCapture, registerCommands } from "~/shortcuts/dispatcher";
import { textDirection } from "~/textDirection";
import { CommandPaletteContent } from "../CommandPaletteContent";
import { readThreadVisits } from "../recentThreads/recentThreadVisitsStore";
import {
  CommandDialog,
  CommandDialogPopup,
  CommandItem,
  CommandList,
  CommandListHeading,
} from "../ui/command";
import { Kbd } from "../ui/kbd";
import { PickerRowContent } from "../ui/picker-row-content";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "./SidebarThreadRow";
import { taskJumpOrder, taskJumpResults } from "./taskJump.logic";
import { taskThreadKey } from "./taskNavigation.logic";

interface TaskJumpProps {
  threads: readonly EnvironmentThreadShell[];
  projectName: (thread: EnvironmentThreadShell) => string;
  onOpen: (thread: EnvironmentThreadShell) => void;
}

export function TaskJump({ threads, projectName, onOpen }: TaskJumpProps) {
  const gt = useGT();
  const label = gt`Quick switch`;
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the local shortcut only while this sidebar is mounted
  useEffect(
    () =>
      registerCommands(
        {},
        {
          observe(event, consumed) {
            if (
              consumed ||
              !event.altKey ||
              event.metaKey ||
              event.shiftKey ||
              event.ctrlKey ||
              event.repeat ||
              event.isComposing ||
              surfaceShortcutKey(event) !== "j" ||
              isInsideKeybindingCapture(event.target) ||
              isEditableFocused(event.target) ||
              isTerminalFocused() ||
              isPreviewFocused() ||
              document.querySelector(
                '[role="dialog"][data-open],[role="alertdialog"],[role="menu"][data-open],[data-app-modal]',
              )
            )
              return;
            event.preventDefault();
            setOpen(true);
          },
        },
      ),
    [],
  );

  return (
    <>
      <SidebarHeaderIconButton
        label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="Alt+j"
        tooltip={
          <span className="inline-flex items-center gap-2">
            {label}
            <Kbd>Alt+J</Kbd>
          </span>
        }
        className="size-6.5"
        onClick={() => setOpen(true)}
      >
        <HistoryIcon />
      </SidebarHeaderIconButton>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandDialogPopup aria-label={label} className="overflow-hidden">
          <TaskJumpList
            threads={threads}
            projectName={projectName}
            onOpen={(thread) => {
              setOpen(false);
              onOpen(thread);
            }}
          />
        </CommandDialogPopup>
      </CommandDialog>
    </>
  );
}

function TaskJumpList({ threads: scope, projectName, onOpen }: TaskJumpProps) {
  const threads = scope.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      thread.handoff?.state !== "departed",
  );
  const gt = useGT();
  const [query, setQuery] = useState("");
  // Status updates must not move a row just as the user presses Enter.
  const [order] = useState(() => taskJumpOrder(threads, readThreadVisits()));
  const [now] = useState(() => new Date().toISOString());
  const rows = taskJumpResults(order, threads, query, projectName);
  return (
    <CommandPaletteContent
      aria-label={gt`Quick switch`}
      mode="none"
      inputProps={{ placeholder: gt`Search chats, projects, groups or branches` }}
      value={query}
      onValueChange={setQuery}
      footerActionLabel={gt`Open thread`}
    >
      <CommandList>
        {rows.length === 0 ? (
          <div role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
            <T>No threads found</T>
          </div>
        ) : query.trim() === "" ? (
          <CommandListHeading>
            <T>Recent threads</T>
          </CommandListHeading>
        ) : null}
        {rows.map((thread) => {
          const key = taskThreadKey(thread);
          const { status, topStatus } = resolveSidebarThreadStatus(
            thread,
            thread.lastVisitedAt ?? undefined,
            threadWokeAt(thread, { now }),
            gt,
          );
          const context = [projectName(thread), thread.group?.name, thread.branch]
            .filter(Boolean)
            .join(" · ");
          return (
            <CommandItem key={key} value={key} onClick={() => onOpen(thread)}>
              <PickerRowContent
                icon={<MessageSquareIcon aria-hidden className="size-4" />}
                title={
                  <span className="truncate" dir={textDirection(thread.title)}>
                    {thread.title || gt`Untitled thread`}
                  </span>
                }
                description={
                  context ? (
                    <span className="truncate text-xs text-muted-foreground" dir="auto">
                      {context}
                    </span>
                  ) : null
                }
              />
              {topStatus ? (
                <span className="shrink-0 text-xs">
                  <ThreadTopStatusLabel thread={thread} status={status} topStatus={topStatus} />
                </span>
              ) : null}
            </CommandItem>
          );
        })}
      </CommandList>
    </CommandPaletteContent>
  );
}
