import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { UsageBucket } from "@t3tools/contracts/usage";

/** What one token of each kind costs, in USD at the provider's API prices. */
export interface ModelRates {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
}

type RatedBucket = Pick<UsageBucket, "model" | "totals" | "categoryCostUsd">;
type SpentTurn = Pick<OrchestrationV2ProviderTurn, "turnTokenUsage">;

/** The prices T3 Code used for the Usage page, read back from its totals per model. */
export function modelRates(buckets: ReadonlyArray<RatedBucket>): ReadonlyMap<string, ModelRates> {
  const sums = new Map<string, { tokens: ModelRates; cost: ModelRates }>();
  const none: ModelRates = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const add = (a: ModelRates, b: ModelRates): ModelRates => ({
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
  });
  for (const { model, totals, categoryCostUsd } of buckets) {
    if (categoryCostUsd === undefined) continue;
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
    const rate = (kind: keyof ModelRates) => (tokens[kind] > 0 ? cost[kind] / tokens[kind] : 0);
    rates.set(model, {
      input: rate("input"),
      cacheRead: rate("cacheRead"),
      cacheWrite: rate("cacheWrite"),
      output: rate("output"),
    });
  }
  return rates;
}

/**
 * What the finished turns of a chat cost, or null while none has a known price. A turn on a model
 * without a price is left out, so the sum is a lower bound.
 */
export function turnsCostUsd(
  turns: ReadonlyArray<SpentTurn>,
  rates: ReadonlyMap<string, ModelRates>,
): number | null {
  let total: number | null = null;
  for (const { turnTokenUsage: usage } of turns) {
    const rate = usage?.models?.length === 1 ? rates.get(usage.models[0]!) : undefined;
    if (usage === undefined || rate === undefined) continue;
    const cached = usage.cachedInputTokens ?? 0;
    const written = usage.cacheCreationTokens ?? 0;
    const fresh = Math.max(0, (usage.inputTokens ?? 0) - cached - written);
    total =
      (total ?? 0) +
      fresh * rate.input +
      cached * rate.cacheRead +
      written * rate.cacheWrite +
      (usage.outputTokens ?? 0) * rate.output;
  }
  return total;
}
