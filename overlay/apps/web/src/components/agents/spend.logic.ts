import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { UsageBucket, UsageCategoryCost } from "@t3tools/contracts/usage";

/** USD per token. A missing sample for a category cannot establish a zero price. */
export type ModelRates = Readonly<Record<keyof UsageCategoryCost, number | null>>;

type RatedBucket = Pick<UsageBucket, "model" | "totals" | "categoryCostUsd" | "unpricedRecords">;
type SpentTurn = Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "promptDropped">;

/** The prices T3 Code used for the Usage page, read back from its totals per model. */
export function modelRates(buckets: ReadonlyArray<RatedBucket>): ReadonlyMap<string, ModelRates> {
  const sums = new Map<string, { tokens: UsageCategoryCost; cost: UsageCategoryCost }>();
  const none: UsageCategoryCost = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const add = (a: UsageCategoryCost, b: UsageCategoryCost): UsageCategoryCost => ({
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
  });
  for (const { model, totals, categoryCostUsd, unpricedRecords } of buckets) {
    // Mixed buckets include the unpriced tokens in the denominator but omit their costs.
    if (categoryCostUsd === undefined || unpricedRecords > 0) continue;
    const sum = sums.get(model) ?? { tokens: none, cost: none };
    sums.set(model, {
      cost: add(sum.cost, categoryCostUsd),
      tokens: add(sum.tokens, {
        input: totals.uncachedInputTokens,
        cacheRead: totals.cachedInputTokens,
        cacheWrite: totals.cacheCreationTokens,
        output: totals.outputTokens,
      }),
    });
  }
  const rates = new Map<string, ModelRates>();
  for (const [model, { tokens, cost }] of sums) {
    if (cost.output === 0 || tokens.output === 0) continue;
    const rate = (kind: keyof UsageCategoryCost) =>
      tokens[kind] > 0 ? cost[kind] / tokens[kind] : null;
    rates.set(model, {
      input: rate("input"),
      cacheRead: rate("cacheRead"),
      cacheWrite: rate("cacheWrite"),
      output: rate("output"),
    });
  }
  return rates;
}

export interface CostEstimate {
  /** Sum of fully priced turns at estimated API rates. Null when none could be priced. */
  readonly usd: number | null;
  readonly pricedTurns: number;
  readonly unpricedTurns: number;
  /** Missing chats have an unknown number of turns. Count them separately. */
  readonly missingChats: number;
  readonly complete: boolean;
}

function turnCost(
  usage: SpentTurn["turnTokenUsage"],
  rates: ReadonlyMap<string, ModelRates>,
): number | null {
  if (usage?.usageStatus !== "complete" || usage.models?.length !== 1) return null;
  const rate = rates.get(usage.models[0]!);
  if (!rate) return null;
  // Native subagent work and compaction lack their own model and token breakdown.
  const other = usage.otherUsage;
  if (other ? other.inputTokens + other.outputTokens > 0 : usage.hasSubagents) return null;
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheCreationTokens ?? 0;
  const tokens = {
    input: usage.inputTokens - cached - written,
    cacheRead: cached,
    cacheWrite: written,
    output: usage.outputTokens,
  };
  let usd = 0;
  for (const kind of ["input", "cacheRead", "cacheWrite", "output"] as const) {
    if (tokens[kind] === 0) continue;
    const price = rate[kind];
    if (tokens[kind] < 0 || price === null || !Number.isFinite(price) || price < 0) return null;
    usd += tokens[kind] * price;
  }
  return usd;
}

export function turnsCost(
  turns: ReadonlyArray<SpentTurn> | undefined,
  rates: ReadonlyMap<string, ModelRates>,
): CostEstimate {
  let usd: number | null = null;
  let pricedTurns = 0;
  let unpricedTurns = 0;
  for (const { turnTokenUsage: usage, promptDropped } of turns ?? []) {
    if (promptDropped || usage?.localCommand) continue;
    const cost = turnCost(usage, rates);
    if (cost === null) {
      unpricedTurns++;
      continue;
    }
    usd = (usd ?? 0) + cost;
    pricedTurns++;
  }
  return {
    usd,
    pricedTurns,
    unpricedTurns,
    missingChats: turns === undefined ? 1 : 0,
    complete: pricedTurns > 0 && unpricedTurns === 0,
  };
}

export function teamCost(estimates: ReadonlyArray<CostEstimate>): CostEstimate {
  let usd: number | null = null;
  let pricedTurns = 0;
  let unpricedTurns = 0;
  let missingChats = 0;
  for (const estimate of estimates) {
    if (estimate.usd !== null) usd = (usd ?? 0) + estimate.usd;
    pricedTurns += estimate.pricedTurns;
    unpricedTurns += estimate.unpricedTurns;
    missingChats += estimate.missingChats;
  }
  return {
    usd,
    pricedTurns,
    unpricedTurns,
    missingChats,
    complete: pricedTurns > 0 && unpricedTurns === 0 && missingChats === 0,
  };
}
