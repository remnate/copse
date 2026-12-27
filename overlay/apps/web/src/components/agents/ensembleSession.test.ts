import { threadKey } from "@t3tools/client-runtime/state/entities";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { expect, it, onTestFinished } from "vite-plus/test";
import {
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
