import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { EnsembleTask } from "./ensemble.logic";

export type QueueItem = Pick<OrchestrationV2Run, "status" | "queueHeld">;

/** T3 releases a held queue on a plain message. Require an explicit queue decision first. */
export function leadSendBlocked(runs: readonly QueueItem[], stopping: boolean) {
  return stopping || runs.some((run) => run.status === "queued" && run.queueHeld === true);
}

export function loadIssue(input: {
  deleted: boolean;
  ready: boolean;
  offline: boolean;
  failed: boolean;
  delayed: boolean;
}) {
  if (input.deleted) return "deleted";
  if (input.ready) return null;
  if (input.offline) return "offline";
  if (input.failed) return "failed";
  return input.delayed ? "delayed" : null;
}

/** A complete body recovered by getTurnItem supersedes the truncated preview. */
export function expandTask(
  task: EnsembleTask,
  detail: Pick<EnsembleTask, "prompt" | "result" | "promptOmitted" | "resultOmitted">,
): EnsembleTask {
  const expanded = { ...task };
  if (detail.prompt && !detail.promptOmitted) {
    expanded.prompt = detail.prompt;
    delete expanded.promptOmitted;
  }
  if (detail.result?.trim() && !detail.resultOmitted) {
    expanded.result = detail.result;
    delete expanded.resultOmitted;
  }
  return expanded;
}
