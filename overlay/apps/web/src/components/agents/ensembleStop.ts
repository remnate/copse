import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { EnsembleTask } from "./ensemble.logic";

/** Follow-ups enter the same child thread before its running task has ended. */
export function currentTask(tasks: ReadonlyArray<EnsembleTask>): EnsembleTask {
  const active =
    tasks.findLast(({ status }) => status === "running" || status === "waiting") ??
    tasks.findLast(({ status }) => status === "pending") ??
    tasks.findLast(({ status }) => status === "idle");
  if (active) return active;

  // Reordering changes the child's queue, but the parent still lists tasks in submission order.
  // A later stop acknowledgement can change updatedAt without changing the result.
  let latest = tasks.at(-1)!;
  let end = -Infinity;
  for (const task of tasks) {
    if (!task.completedAt) continue;
    const time = DateTime.toEpochMillis(task.completedAt);
    if (time >= end) {
      latest = task;
      end = time;
    }
  }
  return latest;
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

/** T3 stops retrying even if a link disappears or a stop is permanently refused.
 * Only the remote run's own terminal result proves it ended there. */
export function remoteStopState(tasks: ReadonlyArray<EnsembleTask>) {
  // Each linked task can still owe a stop, even after another one reported a result.
  if (tasks.some(remoteStopPending)) return "pending";
  const task = currentTask(tasks);
  if (
    task.remoteChild !== undefined &&
    (task.status === "cancelled" || task.status === "interrupted") &&
    (task.remoteResultRunId === undefined || (task.remoteChild.stopCount ?? 0) > 0)
  )
    return "unconfirmed";
  return null;
}

type QueueRun = Pick<OrchestrationV2Run, "id" | "status" | "queueHeld" | "delegatedTaskId">;

/** thread.stop intentionally holds queued work. Cancel only by a separate explicit action. */
export function heldRunTarget(tasks: ReadonlyArray<EnsembleTask>, runs?: ReadonlyArray<QueueRun>) {
  const task = currentTask(tasks);
  if (task.status !== "idle" || task.childThreadId === null || !runs) return null;
  const matches = runs.filter(
    (run) => run.delegatedTaskId === task.id && run.status === "queued" && run.queueHeld === true,
  );
  return matches.length === 1 ? { threadId: task.childThreadId, runId: matches[0]!.id } : null;
}

type StopInput = { readonly threadId: ThreadId; readonly subagentId?: NodeId };

export function ensembleStopPlan(
  threadId: ThreadId,
  leadActive: boolean,
  members: ReadonlyArray<{
    readonly tasks: ReadonlyArray<EnsembleTask>;
    readonly childActive?: boolean;
  }>,
  supportsThreadStop: boolean,
) {
  const targets: StopInput[] = [];
  let unsupported = false;
  const children = members.filter(
    ({ tasks, childActive }) =>
      childActive ||
      tasks.some((task) => isOrchestrationV2WorkActive(task.status) || remoteStopPending(task)),
  );
  // thread.stop walks local and linked descendants even when the lead already ended its turn.
  // A direct subagent.stop cannot reach a linked child.
  if (leadActive || (supportsThreadStop && children.length > 0)) targets.push({ threadId });
  for (const { tasks, childActive } of children) {
    const task = currentTask(tasks);
    if (supportsThreadStop) {
      if (task.childThreadId === null && !task.remoteChild) unsupported = true;
    } else if (childActive && task.childThreadId !== null) {
      targets.push({ threadId: task.childThreadId });
    } else {
      const target = resolveSubagentStopTarget(task);
      if (target?.kind === "subagent") targets.push(target.input);
      else unsupported = true;
    }
  }
  return { targets, unsupported };
}
