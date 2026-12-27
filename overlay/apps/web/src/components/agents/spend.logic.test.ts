import { describe, expect, it } from "vite-plus/test";

import { chatCost, hasUsageGap, modelRates, teamCost, turnsCost } from "./spend.logic";

type Bucket = Parameters<typeof modelRates>[0][number];
type Turn = NonNullable<Parameters<typeof turnsCost>[0]>[number];

const bucket = (model: string, output: number, cost: number): Bucket => ({
  model,
  totals: {
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 10_000_000,
    cacheCreationTokens: 1_000_000,
    outputTokens: output,
    reasoningTokens: 0,
  },
  categoryCostUsd: { input: 4, cacheRead: 2, cacheWrite: 8, output: cost },
  unpricedRecords: 0,
});

const usage = {
  usageScope: "main_agent",
  hasSubagents: false,
  usageStatus: "complete",
  models: ["opus"],
  inputTokens: 100_000,
  cachedInputTokens: 80_000,
  cacheCreationTokens: 15_000,
  outputTokens: 2_000,
} as const;

const turn: Turn = { turnTokenUsage: usage };
const rates = modelRates([bucket("opus", 100_000, 2), bucket("opus", 300_000, 6)]);

describe("modelRates", () => {
  it("reads the price of a token back from the totals", () => {
    const opus = rates.get("opus")!;
    expect(opus.input).toBeCloseTo(4e-6);
    expect(opus.cacheRead).toBeCloseTo(2e-7);
    expect(opus.cacheWrite).toBeCloseTo(8e-6);
    expect(opus.output).toBeCloseTo(2e-5);
  });

  it("leaves out a model without a price", () => {
    expect(modelRates([bucket("local", 5, 0)]).size).toBe(0);
  });

  it("does not dilute rates with tokens from partly priced buckets", () => {
    const bucketRates = modelRates([
      bucket("opus", 100_000, 2),
      { ...bucket("opus", 900_000, 1), unpricedRecords: 1 },
    ]);
    expect(bucketRates.get("opus")?.output).toBeCloseTo(2e-5);
  });

  it("requires a rate for each category the turn consumed", () => {
    const sample = bucket("opus", 100_000, 2);
    const noWritePrice = modelRates([
      { ...sample, totals: { ...sample.totals, cacheCreationTokens: 0 } },
    ]);
    expect(noWritePrice.get("opus")?.cacheWrite).toBeNull();
    expect(turnsCost([turn], noWritePrice).unpricedTurns).toBe(1);
    const noWrites = { turnTokenUsage: { ...usage, cacheCreationTokens: 0 } };
    expect(turnsCost([noWrites], noWritePrice).complete).toBe(true);
  });
});

describe("turnsCost", () => {
  it("counts new, reread and saved context at their own prices", () => {
    const estimate = turnsCost([turn], rates);
    // 5,000 new + 80,000 reread + 15,000 saved + 2,000 written
    expect(estimate.usd).toBeCloseTo(0.02 + 0.016 + 0.12 + 0.04);
    expect(estimate).toMatchObject({
      pricedTurns: 1,
      unpricedTurns: 0,
      missingChats: 0,
      complete: true,
    });
  });

  it("retains the known subtotal without passing it off as the total", () => {
    const unknown = { turnTokenUsage: { ...usage, models: ["unknown"] } };
    const estimate = turnsCost([turn, unknown, {}], rates);
    expect(estimate.usd).toBeCloseTo(0.196);
    expect(estimate).toMatchObject({ pricedTurns: 1, unpricedTurns: 2, complete: false });
  });

  it("rejects ambiguous model attribution and incomplete or inconsistent usage", () => {
    const unknowns: Turn[] = [
      { turnTokenUsage: { ...usage, models: undefined } },
      { turnTokenUsage: { ...usage, models: ["opus", "other"] } },
      { turnTokenUsage: { ...usage, usageStatus: "partial" } },
      { turnTokenUsage: { ...usage, usageStatus: "unavailable" } },
      { turnTokenUsage: { ...usage, inputTokens: 10 } },
      { turnTokenUsage: { ...usage, hasSubagents: true } },
      { turnTokenUsage: { ...usage, otherUsage: { inputTokens: 2, outputTokens: 9 } } },
    ];
    expect(turnsCost(unknowns, rates)).toEqual({
      usd: null,
      pricedTurns: 0,
      unpricedTurns: unknowns.length,
      missingChats: 0,
      complete: false,
    });
  });

  it("ignores dropped requests and provider-local commands", () => {
    expect(
      turnsCost(
        [turn, { promptDropped: true }, { turnTokenUsage: { ...usage, localCommand: true } }],
        rates,
      ),
    ).toEqual(turnsCost([turn], rates));
  });

  it("distinguishes a known zero from unpriced or absent turns", () => {
    const empty = {
      ...usage,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
    };
    expect(turnsCost([{ turnTokenUsage: empty }], rates)).toMatchObject({ usd: 0, complete: true });
    expect(turnsCost([turn], new Map())).toMatchObject({
      usd: null,
      unpricedTurns: 1,
      complete: false,
    });
    expect(turnsCost([], rates)).toMatchObject({ usd: null, missingChats: 0, complete: false });
  });
});

describe("teamCost", () => {
  it("keeps missing chats distinct from unpriced turns", () => {
    const cost = teamCost([
      turnsCost([turn, {}], rates),
      turnsCost([turn], rates),
      turnsCost(undefined, rates),
    ]);
    expect(cost.usd).toBeCloseTo(0.392);
    expect(cost).toMatchObject({
      pricedTurns: 2,
      unpricedTurns: 1,
      missingChats: 1,
      complete: false,
    });
  });

  it("marks the team incomplete when the only gap is an unloaded chat", () => {
    const member = turnsCost([turn], rates);
    const missing = turnsCost(undefined, rates);
    expect(teamCost([member, member]).complete).toBe(true);
    expect(teamCost([member, missing])).toMatchObject({ missingChats: 1, complete: false });
    expect(teamCost([missing])).toMatchObject({ usd: null, complete: false });
    expect(teamCost([])).toMatchObject({ usd: null, complete: false });
  });
});

it("does not blend the same model from two providers", () => {
  const prices = modelRates([
    { ...bucket("opus", 100_000, 2), provider: "codex" },
    { ...bucket("opus", 100_000, 6), provider: "claude" },
  ]);
  expect(turnsCost([turn], prices).complete).toBe(false);
  const turns = [{ ...turn, providerThreadId: "c" as never }];
  expect(
    turnsCost(turns, prices, [{ id: "c" as never, driver: "codex" as never }]).usd,
  ).toBeCloseTo(0.196);
  expect(
    turnsCost(turns, prices, [{ id: "c" as never, driver: "claudeAgent" as never }]).usd,
  ).toBeCloseTo(0.276);
});

it("withholds an ambiguous speed or conflicting price", () => {
  const regular = bucket("opus", 100_000, 2);
  for (const other of [
    { ...regular, speedPremiumUsd: 1 },
    { ...regular, fastCostUsd: 3 },
    { ...regular, ultrafastCostUsd: 4 },
    bucket("opus", 100_000, 4),
  ]) {
    expect(turnsCost([turn], modelRates([regular, other]))).toMatchObject({
      complete: false,
      usd: null,
    });
  }
});

it("never calls a known subtotal complete when another chat has no usage records", () => {
  expect(teamCost([turnsCost([turn], rates), turnsCost([], rates)])).toMatchObject({
    complete: false,
  });
});

it("checks paged references even when the retained runs and turns match one another", () => {
  type Chat = NonNullable<Parameters<typeof chatCost>[0]>;
  const window = {
    runs: [{ id: "new", startedAt: 1, activeAttemptId: "a" }],
    providerTurns: [{ ...turn, id: "paid", runAttemptId: "a" }],
    messages: [{ runId: null }],
    turnItems: [{ runId: "new", providerTurnId: null }],
    historyIncomplete: false,
  } as unknown as Chat;
  const full = chatCost(window, rates);
  expect(full.complete).toBe(true);
  for (const page of [
    { messages: [{ runId: "old" }] },
    { turnItems: [{ runId: "old", providerTurnId: null }] },
    { turnItems: [{ runId: "new", providerTurnId: "missing" }] },
    { turnItems: [{ runId: null, providerTurnId: "missing" }] },
  ]) {
    const merged = { ...window, ...page } as unknown as Chat;
    expect(hasUsageGap(merged)).toBe(true);
    expect(chatCost(merged, rates)).toEqual({ ...full, complete: false });
  }
});
