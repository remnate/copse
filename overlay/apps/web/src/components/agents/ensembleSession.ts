import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import {
  appendUnsentAnswers,
  onThreadRequestsResolved,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  resolveThreadListStatus,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { create } from "zustand";
import type { EnsembleTask } from "./ensemble.logic";

/** An async question can outlive Stop. It can also hide a running turn in the sidebar. */
export function leadActivity(
  shell: ThreadListStatusInput,
  requests: readonly Pick<
    ThreadPendingUserInput,
    "requestId" | "responseMode" | "responseCapability"
  >[],
  teamActive: boolean,
) {
  const summary = shell.source?.pendingRuntimeRequest;
  const blocking = (request: (typeof requests)[number]) =>
    request.responseMode !== "message" && request.responseCapability !== "message";
  const input =
    requests.some(blocking) ||
    (shell.hasPendingUserInput &&
      (summary?.kind !== "user_input" ||
        (summary.blocking ?? !requests.some((request) => request.requestId === summary.id))));
  const needsYou = shell.hasPendingApprovals || input;
  const status = resolveThreadListStatus({
    ...shell,
    hasPendingUserInput: input,
    pendingSubagentRequest: null,
    // Guest messages take precedence in the sidebar but do not pause the agent.
    pendingGuestMessageCount: 0,
  });
  const leadRuns =
    status === "preparing" || status === "working" || (status === "waiting" && !teamActive);
  return { leadRuns, needsYou, leadActive: leadRuns || needsYou };
}

type Edits = Record<string, PendingUserInputDraftAnswer>;
interface ThreadDrafts {
  readonly message: string;
  readonly answers: ReadonlyMap<string, Edits>;
}

// Keep the board's plain text separate from the chat composer's attachments and context.
// Bound inactive threads, never individual questions on the open board.
export const useEnsembleDrafts = create<ReadonlyMap<string, ThreadDrafts>>(() => new Map());

function updateDrafts(ref: ScopedThreadRef, update: (drafts: ThreadDrafts) => ThreadDrafts) {
  const key = threadKey(ref);
  useEnsembleDrafts.setState((current) => {
    const before = current.get(key) ?? { message: "", answers: new Map<string, Edits>() };
    const after = update(before);
    if (after === before) return current;
    const next = new Map(current);
    next.delete(key);
    if (after.message || after.answers.size) next.set(key, after);
    if (next.size > 64) next.delete(next.keys().next().value!);
    return next;
  }, true);
}

export function editLeadMessage(ref: ScopedThreadRef, message: string, sent?: string) {
  updateDrafts(ref, (drafts) =>
    sent !== undefined && drafts.message !== sent ? drafts : { ...drafts, message },
  );
}

export function editAnswer(
  ref: ScopedThreadRef,
  requestId: string,
  questionId: string,
  draft: PendingUserInputDraftAnswer,
) {
  updateDrafts(ref, (drafts) => {
    const answers = new Map(drafts.answers);
    answers.set(requestId, { ...answers.get(requestId), [questionId]: draft });
    return { ...drafts, answers };
  });
}

onThreadRequestsResolved((event) => {
  updateDrafts(event, (drafts) => {
    if (!drafts.answers.size) return drafts;
    const pending = new Set<string>(event.pendingRequestIds);
    const unanswered = new Set<string>(event.unansweredRequestIds);
    const answers = new Map<string, Edits>();
    const unsent: string[] = [];
    // Each projection may repeat older resolutions. Move text and prune its source together.
    for (const [id, edits] of drafts.answers) {
      if (pending.has(id)) answers.set(id, edits);
      else if (unanswered.has(id)) {
        for (const draft of Object.values(edits)) {
          const text = draft.customAnswer?.trim();
          if (text) unsent.push(text);
        }
      }
    }
    if (answers.size === drafts.answers.size) return drafts;
    const message = unsent.length ? appendUnsentAnswers(drafts.message, unsent) : drafts.message;
    return { message, answers };
  });
});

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
