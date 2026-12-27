import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  ensembleBoard,
  type EnsembleChat,
  type EnsembleMessage,
  type EnsembleMember,
} from "./ensemble.logic";
import { ensembleReport } from "./ensembleReport";

const secret = "PRIVATE-TEXT";
const member = {
  key: secret,
  title: secret,
  report: secret,
  checker: true,
  state: "done",
  problems: 0,
} as unknown as EnsembleMember;
const chat = {
  runs: [
    { startedAt: DateTime.makeUnsafe(1), completedAt: DateTime.makeUnsafe(2), status: "completed" },
  ],
  turnItems: [
    { type: "command_execution", command: secret },
    { type: "assistant_message", text: secret },
  ],
  providerTurns: [
    {
      turnTokenUsage: {
        usageStatus: "complete",
        models: [secret],
        inputTokens: 10,
        outputTokens: 5,
      },
    },
  ],
  messages: [{ text: secret }],
  checkpoints: [{ files: [{ path: secret }] }],
} as unknown as EnsembleChat;
const rates = new Map([[secret, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }]]);
const board: EnsembleMessage[] = Array.from({ length: 73 }, (_, i) => ({
  key: secret + i,
  at: i,
  from: "lead",
  to: { member: secret },
  text: secret,
}));
it("retains all board events, anonymous roles, command counts and closed intervals", () => {
  const report = ensembleReport(chat, [member], new Map([[secret, chat]]), board, rates);
  expect(report.metrics).toMatchObject({ messages: 73, tools: 2, tokens: 30, cost_usd: 40 });
  expect(report.traffic).toHaveLength(73);
  expect(report.participants[0]?.sent).toBe(73);
  expect(report.participants[1]).toMatchObject({ received: 73, role: "Проверяющий", turns: 1 });
  expect(report.participants[1]?.intervals).toEqual([
    [new Date(1).toISOString(), new Date(2).toISOString()],
  ]);
  expect(report.checks[0]?.status).toBe("unknown");
  expect(JSON.stringify(report)).not.toContain(secret);
});
it("does not invent a total or finish time for missing chats", () => {
  const report = ensembleReport(chat, [member], new Map(), board, rates);
  expect(report.cost).toMatchObject({ complete: false, usd: 20, missingChats: 1 });
  expect(report.metrics).toMatchObject({ messages: 73, tools: null, tokens: null, cost_usd: null });
  expect(report.participants[1]?.turns).toBeNull();
  expect(report.end).toBeNull();
});
it("keeps unpriced token counts and excludes unfinished intervals", () => {
  const live = {
    ...chat,
    runs: [{ startedAt: DateTime.makeUnsafe(1), completedAt: null }],
  } as unknown as EnsembleChat;
  const report = ensembleReport(live, [], new Map(), [], new Map());
  expect(report.participants[0]?.intervals).toEqual([]);
  expect(report.end).toBeNull();
  expect(report.metrics).toMatchObject({ tokens: 15, cost_usd: null });
});

it("does not count completed work without provider turns as free", () => {
  const child = { ...chat, providerTurns: [] };
  const report = ensembleReport(chat, [member], new Map([[secret, child]]), [], rates);
  expect(report.cost).toMatchObject({ complete: false, usd: 20 });
  expect(report.metrics).toMatchObject({ cost_usd: null, tokens: null });
});

it("withholds counts and final checks for folded or unavailable history", () => {
  const complete = { ...member, verification: "complete" as const };
  for (const child of [
    {
      ...chat,
      turnItems: [
        {
          ...chat.turnItems[0],
          deferredWork: { itemCount: 151, cursor: "next", lastOrdinal: 151 },
        },
      ],
    } as unknown as EnsembleChat,
    { ...chat, historyIncomplete: true },
  ]) {
    const report = ensembleReport(chat, [complete], new Map([[secret, child]]), [], rates);
    expect(report.metrics.tools).toBeNull();
    expect(report.participants[1]?.tools).toBeNull();
    expect(report.checks[0]?.status).toBe("unknown");
    expect(report.notes.join(" ")).toContain("непол");
  }
});

it("marks a live export with open intervals as incomplete", () => {
  const live = {
    ...chat,
    runs: [...chat.runs, { startedAt: DateTime.makeUnsafe(10), completedAt: null }],
  } as unknown as EnsembleChat;
  const report = ensembleReport(live, [], new Map(), [], rates);
  expect(report.participants[0]).toMatchObject({ intervalsComplete: false, end: null });
  expect(report.end).toBeNull();
});

it("marks unknown roles as unresolved instead of identifying a worker", () => {
  const unresolved = { ...member, checker: false, roleUnknown: true };
  const report = ensembleReport(chat, [unresolved], new Map(), [], rates);
  expect(report.participants[1]?.role).toBe("Роль неизвестна");
});

it("withholds the base estimate for a fast run without a matching speed tariff", () => {
  const fast = {
    ...chat,
    runs: [
      { ...chat.runs[0], modelSelection: { options: [{ id: "serviceTier", value: "priority" }] } },
    ],
  } as unknown as EnsembleChat;
  const report = ensembleReport(fast, [], new Map(), [], rates);
  expect(report.cost).toMatchObject({ complete: false, usd: null });
  expect(report.metrics.cost_usd).toBeNull();
});

// History pages append local items and restore messages, leaving the window's runs
// and provider turns untouched. Quiet assistant items carry no text.
const at = DateTime.makeUnsafe;
const oldInput = {
  type: "user_message",
  runId: "old",
  messageId: "ask",
  providerTurnId: null,
  ordinal: 1,
  status: "completed",
};
const oldAnswer = {
  type: "assistant_message",
  runId: "old",
  messageId: "answer",
  providerTurnId: "p1",
  ordinal: 3,
  streaming: false,
  status: "completed",
  completedAt: at(8),
};
const oldMessages = [
  { id: "ask", role: "user", runId: "old", text: "Question", createdAt: at(1) },
  { id: "answer", role: "assistant", runId: "old", text: "Answer", createdAt: at(2) },
  { id: "note", role: "assistant", runId: "old", text: "Progress", createdAt: at(2) },
];
const restored = {
  ...chat,
  subagents: [],
  runtimeRequests: [],
  historyIncomplete: false,
  runs: [
    {
      id: "new",
      userMessageId: "next",
      activeAttemptId: "a2",
      startedAt: at(10),
      completedAt: at(20),
      status: "completed",
    },
  ],
  providerTurns: [{ ...chat.providerTurns[0], id: "p2", runAttemptId: "a2" }],
  messages: [
    ...oldMessages,
    { id: "next", role: "user", runId: "new", text: "Next", createdAt: at(10) },
    { id: "reply", role: "assistant", runId: "new", text: "Reply", createdAt: at(19) },
  ],
  turnItems: [
    { ...oldAnswer, runId: "new", providerTurnId: "p2", messageId: "reply", ordinal: 5 },
    oldInput,
    oldAnswer,
    { ...oldAnswer, messageId: "note", ordinal: 2, phase: "commentary" },
  ],
} as unknown as EnsembleChat;
const boardOf = (lead: EnsembleChat) =>
  ensembleBoard({ leadThreadId: "lead" as never, lead, members: [], chats: new Map() });

it("restores one answer per run, keeping known intervals and prices as partial data", () => {
  const events = boardOf(restored);
  expect(events.map(({ text, at }) => [text, at])).toEqual([
    ["Reply", 20],
    ["Next", 10],
    ["Answer", 8],
    ["Question", 1],
  ]);
  const checked = { ...member, verification: "complete" as const };
  const report = ensembleReport(restored, [checked], new Map([[secret, chat]]), events, rates);
  expect(report.historyIncomplete).toBe(true);
  expect(report.checks[0]?.status).toBe("unknown");
  expect(report.participants[0]).toMatchObject({
    intervalsComplete: false,
    intervals: [[new Date(10).toISOString(), new Date(20).toISOString()]],
    turns: null,
    tokens: null,
    cost: { complete: false, usd: 20 },
  });
  expect(report.metrics).toMatchObject({ messages: 4, tokens: null, cost_usd: null });
  expect(report.cost).toMatchObject({ complete: false, usd: 40 });
});

it("keeps the recipient of restored member replies and the member's open question", () => {
  const child = {
    ...restored,
    messages: [{ ...oldMessages[0], senderThreadId: "lead" }, ...restored.messages.slice(1)],
    turnItems: [
      ...restored.turnItems,
      { type: "user_input_request", requestId: "q", questions: [{ question: "Ready?" }] },
    ],
    runtimeRequests: [
      { id: "q", kind: "user_input", status: "pending", createdAt: at(25), resolvedAt: null },
    ],
  } as unknown as EnsembleChat;
  const events = ensembleBoard({
    leadThreadId: "lead" as never,
    lead: { ...restored, messages: [], runs: [], turnItems: [] },
    members: [member],
    chats: new Map([[secret, child]]),
  });
  expect(
    events.filter((event) => typeof event.from === "object").map((e) => [e.text, e.to]),
  ).toEqual([
    ["Ready?", "lead"],
    ["Reply", "you"],
    ["Answer", "lead"],
  ]);
});

it("never promotes unlinked, intermediate or superseded messages to restored answers", () => {
  const base = { ...restored, messages: oldMessages, runs: [], providerTurns: [] };
  for (const partial of [
    { turnItems: [oldInput] },
    { turnItems: [oldInput, { ...oldAnswer, runId: "another" }] },
    { turnItems: [oldInput, { ...oldAnswer, phase: "commentary" }] },
    { turnItems: [oldInput, { ...oldAnswer, delivery: "async" }] },
    { turnItems: [oldInput, oldAnswer, { ...oldAnswer, ordinal: 4, streaming: true }] },
    { turnItems: [oldInput, oldAnswer, { ...oldInput, ordinal: 4, inputIntent: "steer" }] },
    { providerTurns: [{ id: "p1", promptDropped: true, status: "completed" }] },
    {
      attempts: [
        { id: "retry", runId: "old", attemptOrdinal: 2, status: "completed" },
        { id: "initial", runId: "old", attemptOrdinal: 1, status: "superseded" },
      ],
      providerTurns: [{ id: "p1", runAttemptId: "initial", status: "completed" }],
    },
    {
      runs: [{ ...restored.runs[0], id: "old", activeAttemptId: "retry" }],
      providerTurns: [{ id: "p1", runAttemptId: "original" }],
    },
  ]) {
    const projection = { ...base, ...partial } as unknown as EnsembleChat;
    expect(boardOf(projection).filter((event) => event.from === "lead")).toEqual([]);
  }
});
