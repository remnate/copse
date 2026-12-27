import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import type { EnsembleChat, EnsembleMessage, EnsembleMember } from "./ensemble.logic";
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
