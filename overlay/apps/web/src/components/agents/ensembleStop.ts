import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";

import type { EnsembleTask } from "./ensemble.logic";

/** Follow-ups enter the same child thread before its running task has ended. */
export function currentTask(tasks: ReadonlyArray<EnsembleTask>): EnsembleTask {
  return (
    tasks.findLast(({ status }) => status === "running" || status === "waiting") ??
    tasks.findLast(({ status }) => status === "pending") ??
    tasks.at(-1)!
  );
}

/** A remote interruption can be recorded locally before it reaches the linked environment. */
export function remoteStopPending(task: EnsembleTask): boolean {
  const remote = task.remoteChild;
  return (
    remote !== undefined &&
    (remote.stoppedThere === false ||
      (remote.stoppedThere !== true &&
        (task.status === "cancelled" || task.status === "interrupted")))
  );
}

type StopInput = { readonly threadId: ThreadId; readonly subagentId?: NodeId };

export function ensembleStopPlan(
  threadId: ThreadId,
  leadActive: boolean,
  members: ReadonlyArray<{ readonly tasks: ReadonlyArray<EnsembleTask> }>,
  supportsThreadStop: boolean,
) {
  const targets: StopInput[] = [];
  let unsupported = false;
  const children = members.filter(({ tasks }) =>
    tasks.some((task) => isOrchestrationV2WorkActive(task.status) || remoteStopPending(task)),
  );
  // thread.stop walks local and linked descendants even when the lead already ended its turn.
  // A direct subagent.stop cannot reach a linked child.
  if (leadActive || (supportsThreadStop && children.length > 0)) targets.push({ threadId });
  for (const { tasks } of children) {
    const task = currentTask(tasks);
    if (supportsThreadStop) {
      if (task.childThreadId === null && !task.remoteChild) unsupported = true;
    } else {
      const target = resolveSubagentStopTarget(task);
      if (target?.kind === "subagent") targets.push(target.input);
      else unsupported = true;
    }
  }
  return { targets, unsupported };
}
