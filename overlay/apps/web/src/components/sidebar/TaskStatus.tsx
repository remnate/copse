import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  Clock3Icon,
  UnplugIcon,
} from "lucide-react";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";

const rank: Record<ThreadListStatus, number> = {
  input: 0,
  approval: 0,
  action: 0,
  request: 0,
  limited: 1,
  failed: 2,
  working: 3,
  preparing: 3,
  waiting: 4,
  connecting: 5,
  reconnecting: 5,
  offline: 5,
  ready: 6,
};

/** A question in a child chat must stay visible when its task is collapsed. */
export function TaskStatus({ threads }: { threads: readonly EnvironmentThreadShell[] }) {
  const gt = useGT();
  const visited = useUiStateStore((s) => s.threadLastVisitedAtById);
  let priority = 7;
  let unseen = false;
  for (const t of threads) {
    const local = visited[scopedThreadKey(scopeThreadRef(t.environmentId, t.id))];
    const row = { ...t, lastVisitedAt: resolveThreadLastVisitedAt(t.lastVisitedAt, local) };
    priority = Math.min(priority, rank[resolveThreadListRowStatus(row)]);
    unseen ||= hasUnseenCompletion(row);
  }
  const props = { className: "size-3.5 shrink-0", role: "img" };
  switch (priority) {
    case 0:
      return (
        <CircleHelpIcon
          {...props}
          className="size-3.5 shrink-0 text-warning-foreground"
          aria-label={gt`Needs your input`}
        />
      );
    case 1:
      return (
        <Clock3Icon
          {...props}
          className="size-3.5 shrink-0 text-warning-foreground"
          aria-label={gt`Usage limit reached`}
        />
      );
    case 2:
      return (
        <CircleAlertIcon
          {...props}
          className="size-3.5 shrink-0 text-error-foreground"
          aria-label={gt({ context: "thread status" })`Failed`}
        />
      );
    case 3:
      return (
        <span
          role="img"
          aria-label={gt({ context: "thread status" })`Working`}
          className="grid size-3.5 shrink-0 place-items-center"
        >
          <span className="size-2 rounded-full bg-info" />
        </span>
      );
    case 4:
      return <CircleDashedIcon {...props} aria-label={gt({ context: "thread status" })`Waiting`} />;
    case 5:
      return <UnplugIcon {...props} aria-label={gt`Disconnected`} />;
    default:
      return unseen ? (
        <CircleCheckIcon
          {...props}
          className="size-3.5 shrink-0 text-success-foreground"
          aria-label={gt({ context: "thread status" })`Done`}
        />
      ) : (
        <span aria-hidden className="grid size-3.5 shrink-0 place-items-center">
          <span className="size-1.5 rounded-full bg-current opacity-35" />
        </span>
      );
  }
}
