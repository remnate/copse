import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  GitBranchIcon,
  MessagesSquareIcon,
  PinIcon,
  PlusIcon,
  ListTreeIcon,
  Rows3Icon,
} from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { readThreadVisits } from "../recentThreads/recentThreadVisitsStore";
import { TaskSplitMenu } from "./TaskControls";
import { TaskStatus } from "./TaskStatus";
import {
  resumeTask,
  isSingleChat,
  taskThreadKey,
  type TaskProject,
  type NavigationTask,
} from "./taskNavigation.logic";
import { useTaskVisits } from "./useTaskNavigation";

type Thread = EnvironmentThreadShell;
const button =
  "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-hidden transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function TaskModeToggle({ enabled, onClick }: { enabled: boolean; onClick: () => void }) {
  const gt = useGT();
  const label = enabled ? gt`Use classic list` : gt`Group chats by task`;
  const Icon = enabled ? ListTreeIcon : Rows3Icon;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          type="button"
          data-task-mode=""
          aria-pressed={enabled}
          aria-label={label}
          onClick={onClick}
          className={cn(
            "inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            enabled && "bg-sidebar-row-selected text-sidebar-foreground",
          )}
        >
          <Icon aria-hidden className="size-4" />
        </button>
      }
    />
  );
}

export function TaskList({
  projects,
  projectByKey,
  projectName,
  openKey,
  current,
  collapsed,
  toggleProject,
  focused,
  onOpen,
  onNewThread,
  renderRow,
}: {
  projects: readonly TaskProject[];
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectName: (thread: Thread) => string;
  openKey: string | null;
  current: NavigationTask | null;
  collapsed: ReadonlySet<string>;
  toggleProject: (key: string) => void;
  focused: boolean;
  onOpen: (thread: Thread) => void;
  onNewThread: (thread: Thread) => void;
  renderRow: (
    thread: Thread,
    child: boolean,
    parent: string,
    related?: readonly Thread[],
  ) => ReactNode;
}) {
  const gt = useGT();
  const visits = useTaskVisits();
  return (
    <>
      {projects.map(({ key, tasks }) => {
        const first = tasks[0]!.roots[0]!;
        const project = projectByKey.get(key);
        const name = projectName(first);
        const closed = collapsed.has(key);
        const Chevron = closed ? ChevronRightIcon : ChevronDownIcon;
        return (
          <li key={key} data-task-project="" className="mt-2 min-w-0 list-none first:mt-0">
            <div className="group/task-project flex items-center gap-1">
              <button
                type="button"
                className={cn(
                  button,
                  "h-8 flex-1 gap-1.5 px-1 text-sm font-semibold text-sidebar-foreground",
                )}
                data-sidebar-row={"task-project:" + key}
                disabled={focused}
                aria-expanded={!closed}
                onClick={() => toggleProject(key)}
              >
                <Chevron aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                {project && !project.isScratch ? (
                  <ProjectFavicon project={project} className="size-4 shrink-0" />
                ) : (
                  <FolderIcon aria-hidden className="size-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate" dir={textDirection(name)}>
                  {name}
                </span>
                {closed ? <TaskStatus threads={tasks.flatMap((t) => t.threads)} /> : null}
                <span className="text-xs font-normal text-sidebar-muted-foreground tabular-nums">
                  {tasks.length}
                </span>
              </button>
              {current && openKey && tasks.includes(current) && !closed ? (
                <TaskSplitMenu task={current} openKey={openKey} />
              ) : null}
              {project && project.archivedAt == null && !project.isScratch ? (
                <SharedTooltipTrigger
                  label={gt`New thread`}
                  render={
                    <button
                      type="button"
                      data-sidebar-action-for={"task-project:" + key}
                      aria-label={gt`New thread in ${{ project: name }}`}
                      onClick={() => onNewThread(first)}
                      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <PlusIcon aria-hidden className="size-3.5" />
                    </button>
                  }
                />
              ) : null}
            </div>
            {!closed ? (
              <ul className="flex min-w-0 flex-col gap-0.5">
                {tasks.map((task) => {
                  const selected = task === current;
                  const lead = task.roots[0]!;
                  const children = task.threads.slice(task.roots.length);
                  const single = isSingleChat(task);
                  const nested =
                    selected && children.length > 0 ? (
                      <ChildChats
                        parent={single ? taskThreadKey(lead) : "task:" + task.key}
                        threads={children}
                        openKey={openKey}
                        onOpen={onOpen}
                      />
                    ) : null;
                  if (single)
                    return (
                      <Fragment key={task.key}>
                        {renderRow(lead, false, "task-project:" + key, task.threads)}
                        {nested}
                      </Fragment>
                    );
                  const title = task.title.trim() || gt`Untitled thread`;
                  return (
                    <li
                      key={task.key}
                      data-copse-task=""
                      className={cn(
                        "min-w-0 list-none rounded-lg border border-transparent",
                        selected && "border-sidebar-foreground/20 bg-sidebar-foreground/[0.055]",
                      )}
                    >
                      <button
                        type="button"
                        data-task-open=""
                        data-sidebar-row={"task:" + task.key}
                        data-sidebar-parent={"task-project:" + key}
                        className={cn(button, "block py-2 text-sidebar-foreground")}
                        onClick={() => onOpen(resumeTask(task, [...readThreadVisits(), ...visits]))}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <TaskStatus threads={task.threads} />
                          <span
                            dir={textDirection(title)}
                            className={cn(
                              "min-w-0 flex-1 truncate text-sm",
                              selected ? "font-semibold" : "font-medium",
                            )}
                          >
                            {title}
                          </span>
                          {task.roots.some((t) => t.pinnedAt != null) ? (
                            <PinIcon
                              aria-label={gt`Pinned`}
                              className="size-3 text-sidebar-muted-foreground"
                            />
                          ) : null}
                          <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-sidebar-muted-foreground tabular-nums">
                            <MessagesSquareIcon aria-hidden className="size-3" />
                            {task.roots.length}
                          </span>
                        </span>
                        {task.branch ? (
                          <span className="mt-0.5 flex min-w-0 items-center gap-1 ps-5.5 text-2xs text-sidebar-muted-foreground">
                            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                            <span dir="ltr" className="truncate">
                              {task.branch}
                            </span>
                          </span>
                        ) : null}
                      </button>
                      {selected ? (
                        <ul className="mx-1 mb-1 ms-4 flex min-w-0 flex-col gap-px border-s border-sidebar-foreground/15 ps-1">
                          {task.threads
                            .slice(0, task.roots.length)
                            .map((t) => renderRow(t, true, "task:" + task.key))}
                          {nested}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </>
  );
}

/** Keep secondary chats out of the task list until requested. Following a direct
 * link still shows the current child without expanding all its siblings. */
function ChildChats({
  threads,
  parent,
  openKey,
  onOpen,
}: {
  threads: readonly Thread[];
  parent: string;
  openKey: string | null;
  onOpen: (thread: Thread) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const selected = threads.find((t) => taskThreadKey(t) === openKey);
  const visible = expanded ? threads : selected ? [selected] : [];
  const id = "children:" + parent;
  const hasSideChats = threads.some((t) => t.lineage.sideChat);
  const label = !hasSideChats
    ? gt`Subagents`
    : threads.every((t) => t.lineage.sideChat)
      ? gt`Side chats`
      : gt`Subagents and side chats`;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li data-task-children="" className="ms-3 min-w-0 list-none">
      <button
        data-sidebar-row={id}
        data-sidebar-parent={parent}
        type="button"
        className={cn(button, "h-7 text-xs text-sidebar-muted-foreground")}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Chevron aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
        <span className="tabular-nums">{threads.length}</span>
        <TaskStatus threads={threads} />
      </button>
      {visible.length > 0 ? (
        <ul className="ms-2 border-s border-sidebar-foreground/15 ps-1">
          {visible.map((t) => {
            const key = taskThreadKey(t);
            return (
              <li key={key} className="min-w-0 list-none">
                <button
                  type="button"
                  className={cn(
                    button,
                    "h-8 text-xs text-sidebar-muted-foreground",
                    openKey === key && "bg-sidebar-row-active font-medium text-sidebar-foreground",
                  )}
                  data-sidebar-row={key}
                  data-sidebar-parent={id}
                  aria-current={openKey === key ? "page" : undefined}
                  onClick={() => onOpen(t)}
                >
                  <TaskStatus threads={[t]} />
                  <span className="truncate" dir={textDirection(t.title)}>
                    {t.title || gt`Untitled thread`}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}
