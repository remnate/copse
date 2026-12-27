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
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import { CommandId, type MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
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
interface StopAttempt {
  readonly token: symbol;
  readonly before: number;
  readonly phase: "pending" | "unconfirmed";
  readonly sequence?: number;
}

interface ThreadDrafts {
  readonly sending?: MessageId | undefined;
  readonly retryId?: MessageId | undefined;
  readonly stop?: StopAttempt | undefined;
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
    if (after.message || after.answers.size || after.sending || after.stop) {
      // Editing (including recovered answers) starts a new draft even if the user later
      // restores the same text. A late reply may only clear its own draft.
      next.set(key, before.message === after.message ? after : { ...after, retryId: undefined });
    }
    if (next.size > 64) {
      for (const [id, draft] of next) {
        if (draft.sending || draft.stop) continue;
        next.delete(id);
        break;
      }
    }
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
    return { ...drafts, message, answers };
  });
});

export type QueueItem = Pick<OrchestrationV2Run, "status" | "queueHeld">;

/** T3 releases a held queue on a plain message. Require an explicit queue decision first. */
export function leadSendBlocked(runs: readonly QueueItem[], stopping: boolean) {
  return stopping || runs.some((run) => run.status === "queued" && run.queueHeld === true);
}

function liveProjection(ref: ScopedThreadRef, state: EnvironmentThreadState) {
  const data = Option.getOrNull(state.data);
  return state.status === "live" && data?.thread.id === ref.threadId ? data : null;
}

// A queued turn can predate its message. Steering instead adds a message to an existing run.
export function leadSendAccepted(
  ref: ScopedThreadRef,
  state: EnvironmentThreadState,
  id: MessageId,
) {
  const thread = liveProjection(ref, state);
  return (
    thread !== null &&
    (thread.runs.some((run) => run.threadId === ref.threadId && run.userMessageId === id) ||
      thread.messages.some(
        (message) =>
          message.threadId === ref.threadId &&
          message.id === id &&
          message.role === "user" &&
          message.runId !== null,
      ))
  );
}

export function finishLeadSend(ref: ScopedThreadRef, id: MessageId, accepted: boolean) {
  updateDrafts(ref, (draft) => {
    if (draft.sending !== id && draft.retryId !== id) return draft;
    const message = accepted && draft.retryId === id ? "" : draft.message;
    return { ...draft, sending: undefined, message };
  });
}

export function beginLeadSend(
  ref: ScopedThreadRef,
  text: string,
  state: EnvironmentThreadState,
  newId: () => MessageId,
) {
  const draft = useEnsembleDrafts.getState().get(threadKey(ref));
  const lead = liveProjection(ref, state);
  if (
    !draft ||
    !lead ||
    draft.sending ||
    draft.message !== text ||
    !text.trim() ||
    leadSendBlocked(lead.runs, !!draft.stop)
  )
    return null;
  if (draft.retryId && leadSendAccepted(ref, state, draft.retryId)) {
    finishLeadSend(ref, draft.retryId, true);
    return null;
  }
  // T3 replays receipts by commandId, while its live projection identifies messageId.
  const messageId = draft.retryId ?? newId();
  updateDrafts(ref, (current) => ({ ...current, sending: messageId, retryId: messageId }));
  return { messageId, commandId: CommandId.make(messageId) };
}

export function beginEnsembleStop(ref: ScopedThreadRef, before: number) {
  const previous = useEnsembleDrafts.getState().get(threadKey(ref))?.stop;
  if (previous?.phase === "pending") return null;
  const token = Symbol();
  updateDrafts(ref, (draft) => ({ ...draft, stop: { token, before, phase: "pending" } }));
  // The deadline follows the command across route changes. It enables another Stop, never Send.
  setTimeout(() => {
    updateDrafts(ref, (draft) =>
      draft.stop?.token === token
        ? { ...draft, stop: { ...draft.stop, phase: "unconfirmed" } }
        : draft,
    );
  }, 10_000);
  return token;
}

export function finishEnsembleStop(
  ref: ScopedThreadRef,
  token: symbol,
  sequence: number,
  incomplete: boolean,
) {
  updateDrafts(ref, (draft) => {
    if (draft.stop?.token !== token) return draft;
    const phase = incomplete ? "unconfirmed" : draft.stop.phase;
    return { ...draft, stop: { ...draft.stop, phase, sequence } };
  });
}

export function stopProjected(
  ref: ScopedThreadRef,
  state: EnvironmentThreadState,
  stop: StopAttempt,
) {
  const lead = liveProjection(ref, state);
  if (!lead) return false;
  // If the RPC reply never arrives, a newer, quiescent live snapshot can still confirm Stop.
  // A timeout on its own is never enough to release the lock.
  if (stop.sequence === undefined) {
    if (stop.phase === "pending" || state.sequence <= stop.before) return false;
  } else if (state.sequence < stop.sequence) return false;
  // The shell may say idle before a hold arrives. Wait for the actual lead queue.
  return !lead.runs.some(
    (run) =>
      run.status === "running" ||
      run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "waiting" ||
      (run.status === "queued" && !run.queueHeld),
  );
}

export function clearEnsembleStop(ref: ScopedThreadRef, stop: StopAttempt) {
  updateDrafts(ref, (draft) => (draft.stop === stop ? { ...draft, stop: undefined } : draft));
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
