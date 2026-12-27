import { threadKey } from "@t3tools/client-runtime/state/entities";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import {
  EnvironmentId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  beginEnsembleStop,
  beginLeadSend,
  clearEnsembleStop,
  finishEnsembleStop,
  finishLeadSend,
  leadSendAccepted,
  stopProjected,
  editAnswer,
  editLeadMessage,
  expandTask,
  leadActivity,
  leadSendBlocked,
  loadIssue,
  useEnsembleDrafts,
} from "./ensembleSession";
import type { EnsembleTask } from "./ensemble.logic";
import { ensembleStopPlan } from "./ensembleStop";

const ref = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("lead") };
const requestId = RuntimeRequestId.make("ask");
const question = { requestId, responseCapability: "message" } as const;
const pending = { id: requestId, kind: "user_input", createdAt: DateTime.makeUnsafe(0) } as const;
const shell = {
  hasPendingApprovals: false,
  hasPendingUserInput: true,
  source: { pendingRuntimeRequest: { ...pending, blocking: false } },
  runtime: {
    status: "interrupted",
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-12-28T00:00:00Z",
  },
} as const;

it("keeps Stop available during an async question and releases the paused queue after Stop", () => {
  const running = { ...shell, runtime: { ...shell.runtime, status: "running" as const } };
  expect(leadActivity(running, [question], false)).toMatchObject({
    leadActive: true,
    leadRuns: true,
  });
  expect(leadActivity(shell, [question], false)).toEqual({
    leadActive: false,
    leadRuns: false,
    needsYou: false,
  });
  expect(leadActivity(shell, [], false).leadActive).toBe(false);
  const legacy = { ...shell, source: { pendingRuntimeRequest: pending } };
  expect(leadActivity(legacy, [question], false).leadActive).toBe(false);
  expect(leadActivity(legacy, [], false).leadActive).toBe(true);
  expect(leadActivity({ ...shell, hasPendingApprovals: true }, [question], false).leadActive).toBe(
    true,
  );
  expect(
    leadActivity(
      shell,
      [question, { requestId: RuntimeRequestId.make("live"), responseCapability: "live" }],
      false,
    ).leadActive,
  ).toBe(true);
});

it("keeps Stop available when a guest message hides the lead's running status", () => {
  const running = {
    ...shell,
    hasPendingUserInput: false,
    pendingGuestMessageCount: 1,
    runtime: { ...shell.runtime, status: "running" as const, activeRunId: RunId.make("A") },
  };
  const activity = leadActivity(running, [], false);
  expect(ensembleStopPlan(ref.threadId, activity.leadActive, [], true).targets).toEqual([
    { threadId: ref.threadId },
  ]);
  expect(activity).toEqual({ leadActive: true, leadRuns: true, needsYou: false });
  expect(leadActivity(running, [question], false)).toEqual(activity);
  expect(leadActivity({ ...running, runtime: shell.runtime }, [], false).leadActive).toBe(false);
});

it.each(["cancelled", "expired", "resolved"] as const)(
  "recovers typed answers exactly once after closing without sending (%s)",
  (status) => {
    onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
    const read = () => useEnsembleDrafts.getState().get(threadKey(ref));
    const announce = makeThreadRequestsResolvedAnnouncer(ref.environmentId, ref.threadId);
    const sent = RuntimeRequestId.make("sent");
    const open = RuntimeRequestId.make("open");
    announce([requestId, sent, open].map((id) => ({ id, status: "pending" as const })));
    editLeadMessage(ref, "existing");
    editAnswer(ref, requestId, "notes", { customAnswer: "first\nsecond" });
    editAnswer(ref, requestId, "blank", { customAnswer: "  " });
    editAnswer(ref, requestId, "option", { selectedOptionValues: ["choice"] });
    editAnswer(ref, requestId, "detail", { customAnswer: "third" });
    editAnswer(ref, sent, "notes", { customAnswer: "delivered" });
    editAnswer(ref, open, "notes", { customAnswer: "still pending" });
    const closed = { id: requestId, status };
    const answered = { id: sent, status: "resolved", answers: { notes: "delivered" } } as const;
    announce([closed, answered, { id: open, status: "pending" }]);
    const text = "existing\n\nfirst\nsecond\n\nthird";
    expect(read()?.message).toBe(text);
    expect([...read()!.answers.keys()]).toEqual([open]);
    expect(read()?.answers.get(open)?.notes?.customAnswer).toBe("still pending");
    announce([closed, answered, { id: open, status: "resolved", answers: { notes: "sent" } }]);
    expect(read()?.message).toBe(text);
    expect(read()?.answers.size).toBe(0);
  },
);

it("keeps messages and answers isolated across chats, hosts and requests until resolved", () => {
  onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
  const other = { ...ref, threadId: ThreadId.make("other") };
  const remote = { ...ref, environmentId: EnvironmentId.make("remote") };
  const read = (target = ref) => useEnsembleDrafts.getState().get(threadKey(target));
  const otherRequest = RuntimeRequestId.make("follow-up");
  editLeadMessage(ref, "hello");
  editAnswer(ref, requestId, "notes", { customAnswer: "mine" });
  editAnswer(ref, requestId, "choice", { selectedOptionValues: ["start"] });
  editAnswer(ref, otherRequest, "notes", { customAnswer: "another" });
  expect(read(other)).toBeUndefined();
  expect(read(remote)).toBeUndefined();
  editAnswer(remote, requestId, "notes", { customAnswer: "remote" });
  editLeadMessage(other, "other");
  expect(read()?.answers.get(requestId)).toEqual({
    notes: { customAnswer: "mine" },
    choice: { selectedOptionValues: ["start"] },
  });
  editLeadMessage(ref, "changed");
  editLeadMessage(ref, "", "hello");
  expect(read()?.message).toBe("changed");
  const announce = makeThreadRequestsResolvedAnnouncer(ref.environmentId, ref.threadId);
  announce([{ id: otherRequest, status: "pending" }]);
  expect(read()?.answers.has(requestId)).toBe(false);
  expect(read()?.answers.get(otherRequest)?.notes?.customAnswer).toBe("another");
  expect(read(remote)?.answers.get(requestId)?.notes?.customAnswer).toBe("remote");
  expect(read(other)?.message).toBe("other");
  announce([]);
  expect(read()?.message).toBe("changed");
  editLeadMessage(ref, "", "changed");
  expect(read()).toBeUndefined();
});

it("bounds stored threads without evicting questions from a busy board", () => {
  onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
  for (let index = 0; index < 70; index++) {
    editLeadMessage({ ...ref, threadId: ThreadId.make(`chat-${index}`) }, "draft");
    editAnswer(ref, `request-${index}`, "notes", { customAnswer: "answer" });
  }
  const drafts = useEnsembleDrafts.getState();
  expect(drafts.size).toBeLessThanOrEqual(64);
  expect(drafts.get(threadKey(ref))?.answers.size).toBe(70);
});

it("keeps Enter from releasing a paused lead queue or racing Stop", () => {
  expect(leadSendBlocked([], true)).toBe(true);
  expect(leadSendBlocked([{ status: "queued", queueHeld: true }], false)).toBe(true);
  expect(leadSendBlocked([{ status: "queued", queueHeld: false }], false)).toBe(false);
  expect(leadSendBlocked([{ status: "cancelled", queueHeld: true }], false)).toBe(false);
});

it("shows an unavailable state for a failed initial load without discarding a ready chat on disconnect", () => {
  const input = { ready: false, failed: false, deleted: false, offline: false, delayed: false };
  expect(loadIssue(input)).toBeNull();
  for (const key of ["offline", "deleted", "failed", "delayed"])
    expect(loadIssue({ ...input, [key]: true })).toBe(key);
  expect(loadIssue({ ...input, ready: true, offline: true })).toBeNull();
  expect(loadIssue({ ...input, ready: true, deleted: true })).toBe("deleted");
});

it("clears omission markers only when each full body arrives", () => {
  const summary = {
    prompt: "",
    promptOmitted: true,
    result: "preview",
    resultOmitted: true,
  } as EnsembleTask;
  const first = expandTask(summary, { prompt: "Check", result: null });
  expect(first.promptOmitted).toBeUndefined();
  expect(first.resultOmitted).toBe(true);
  const second = expandTask(first, { prompt: "", result: "Final verdict" });
  expect(second.resultOmitted).toBeUndefined();
  expect(second.result).toBe("Final verdict");
  expect(summary.resultOmitted).toBe(true);
  expect(expandTask(summary, { prompt: "", result: "preview", resultOmitted: true })).toEqual(
    summary,
  );
});

function liveState(
  runs: readonly Partial<OrchestrationV2ThreadProjection["runs"][number]>[] = [],
  messages: readonly Partial<OrchestrationV2ThreadProjection["messages"][number]>[] = [],
): EnvironmentThreadState {
  return {
    status: "live",
    sequence: 8,
    data: Option.some({
      thread: { id: ref.threadId },
      runs,
      messages,
    } as OrchestrationV2ThreadProjection),
  } as EnvironmentThreadState;
}

function openBoard() {
  onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
  const read = () => useEnsembleDrafts.getState().get(threadKey({ ...ref }));
  const newId = vi.fn(() => MessageId.make("first"));
  const send = (state = liveState()) => beginLeadSend({ ...ref }, "hello", state, newId);
  editLeadMessage(ref, "hello");
  return { read, send, newId };
}

it("keeps the pending send on reopen and replays the same command and message on retry", () => {
  const { read, send, newId } = openBoard();
  const first = send()!;
  expect(read()?.sending).toBe(first.messageId);
  expect(send()).toBeNull();
  const remote = { ...ref, environmentId: EnvironmentId.make("remote") };
  editLeadMessage(remote, "hello");
  expect(beginLeadSend(remote, "hello", liveState(), () => MessageId.make("second"))).toBeTruthy();
  finishLeadSend(ref, first.messageId, false);
  expect(read()?.message).toBe("hello");
  expect(send()).toEqual(first);
  expect(newId).toHaveBeenCalledOnce();
  finishLeadSend(ref, first.messageId, true);
  expect(read()).toBeUndefined();
  expect(send()).toBeNull();
});

it("leaves new edits alone, even if the user retyped the original text", () => {
  const { read, send, newId } = openBoard();
  const first = send()!;
  editLeadMessage(ref, "changed");
  editLeadMessage(ref, "hello");
  expect(send()).toBeNull();
  finishLeadSend(ref, first.messageId, true);
  expect(read()?.message).toBe("hello");
  newId.mockReturnValue(MessageId.make("second"));
  const second = send()!;
  expect(second.commandId).not.toBe(first.commandId);
  finishLeadSend(ref, first.messageId, true);
  expect(read()?.sending).toBe(second.messageId);
});

it.each(["queue", "steer"])("reconciles a late %s acceptance before dispatch on reopen", (kind) => {
  const { read, send, newId } = openBoard();
  const { messageId } = send()!;
  finishLeadSend(ref, messageId, false);
  const message = { threadId: ref.threadId, role: "user" as const, id: messageId };
  const accepted =
    kind === "queue"
      ? liveState([{ threadId: ref.threadId, userMessageId: messageId, status: "queued" }])
      : liveState([], [{ ...message, runId: RunId.make("existing") }]);
  expect(leadSendAccepted(ref, { ...accepted, status: "cached" }, messageId)).toBe(false);
  expect(leadSendAccepted(ref, liveState([], [{ ...message, runId: null }]), messageId)).toBe(
    false,
  );
  expect(leadSendAccepted(ref, accepted, MessageId.make("different"))).toBe(false);
  expect(send(accepted)).toBeNull();
  expect(newId).toHaveBeenCalledOnce();
  expect(read()).toBeUndefined();
});

it("protects Stop through remount, delayed queue projection, timeout and a superseded reply", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { read, send } = openBoard();
  const first = beginEnsembleStop(ref, 7)!;
  expect(beginEnsembleStop({ ...ref }, 7)).toBeNull();
  for (let i = 0; i < 70; i++) editLeadMessage({ ...ref, threadId: ThreadId.make(String(i)) }, "x");
  expect(read()?.stop?.phase).toBe("pending");
  expect(send()).toBeNull();
  vi.advanceTimersByTime(10_000);
  expect(read()?.stop?.phase).toBe("unconfirmed");
  expect(send()).toBeNull();
  const retry = beginEnsembleStop({ ...ref }, 7)!;
  finishEnsembleStop(ref, first, 9, false);
  expect(read()?.stop?.token).toBe(retry);
  expect(stopProjected(ref, liveState(), read()!.stop!)).toBe(false);
  finishEnsembleStop(ref, retry, 8, false);
  const stop = read()!.stop!;
  expect(stopProjected(ref, { ...liveState(), sequence: 7 }, stop)).toBe(false);
  expect(stopProjected(ref, { ...liveState(), status: "cached" }, stop)).toBe(false);
  expect(stopProjected(ref, liveState([{ status: "queued" }]), stop)).toBe(false);
  const held = liveState([{ status: "queued", queueHeld: true }]);
  expect(stopProjected(ref, held, stop)).toBe(true);
  clearEnsembleStop(ref, stop);
  expect(send(held)).toBeNull();
  expect(send(liveState([{ status: "cancelled" }]))).toBeTruthy();
});

it("unlocks an idle board when the stop receipt and a late live snapshot agree", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { read, send } = openBoard();
  const token = beginEnsembleStop(ref, 7)!;
  finishEnsembleStop(ref, token, 8, false);
  vi.advanceTimersByTime(11_000);
  const stop = read()!.stop!;
  expect(stopProjected(ref, liveState([{ status: "running" }]), stop)).toBe(false);
  expect(stopProjected(ref, liveState([{ status: "interrupted" }]), stop)).toBe(true);
  clearEnsembleStop(ref, stop);
  expect(send()).toBeTruthy();
});

it("requires new live evidence if Stop loses its reply while the board is closed", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { read } = openBoard();
  beginEnsembleStop(ref, 8);
  vi.advanceTimersByTime(11_000);
  const stop = read()!.stop!;
  expect(stopProjected(ref, liveState(), stop)).toBe(false);
  expect(stopProjected(ref, { ...liveState(), sequence: 9 }, stop)).toBe(true);
});
