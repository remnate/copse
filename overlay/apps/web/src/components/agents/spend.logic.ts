import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { UsageBucket, UsageCategoryCost } from "@t3tools/contracts/usage";

/** USD per token. A missing sample for a category cannot establish a zero price. */
export type ModelRates = Readonly<Record<keyof UsageCategoryCost, number | null>>;

type RatedBucket = Pick<
  UsageBucket,
  | "model"
  | "totals"
  | "categoryCostUsd"
  | "unpricedRecords"
  | "fastCostUsd"
  | "ultrafastCostUsd"
  | "speedPremiumUsd"
> &
  Partial<Pick<UsageBucket, "provider">>;
type SpentTurn = Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "promptDropped"> &
  Partial<Pick<OrchestrationV2ProviderTurn, "providerThreadId">>;
type Driver = Pick<OrchestrationV2ProviderThread, "id" | "driver">;
const categories = ["input", "cacheRead", "cacheWrite", "output"] as const;

const rateKey = (provider: string, model: string) => JSON.stringify([provider, model]);

/** Keep providers separate. Aggregate buckets don't identify which turns used speed premiums. */
export function modelRates(buckets: ReadonlyArray<RatedBucket>): ReadonlyMap<string, ModelRates> {
  const byModel = new Map<string, Set<string>>();
  const sums = new Map<string, { tokens: UsageCategoryCost; cost: UsageCategoryCost }>();
  const ambiguous = new Set<string>();
  for (const bucket of buckets) {
    const { model, totals, categoryCostUsd: cost, unpricedRecords } = bucket;
    const key = rateKey(bucket.provider ?? "", model);
    const providers = byModel.get(model) ?? new Set<string>();
    byModel.set(model, providers.add(key));
    if (bucket.fastCostUsd || bucket.ultrafastCostUsd || bucket.speedPremiumUsd) {
      ambiguous.add(key);
      continue;
    }
    if (!cost || unpricedRecords > 0) continue;
    const tokens: UsageCategoryCost = {
      input: totals.uncachedInputTokens,
      cacheRead: totals.cachedInputTokens,
      cacheWrite: totals.cacheCreationTokens,
      output: totals.outputTokens,
    };
    const previous = sums.get(key);
    if (!previous) {
      sums.set(key, { tokens, cost });
      continue;
    }
    // T3 rounds costs to one millionth of a dollar. Don't average incompatible unit prices.
    for (const kind of categories) {
      const n = tokens[kind],
        m = previous.tokens[kind];
      if (n && m && Math.abs(cost[kind] * m - previous.cost[kind] * n) > 1e-6 * (m + n))
        ambiguous.add(key);
    }
    const plus = (x: UsageCategoryCost, y: UsageCategoryCost): UsageCategoryCost => ({
      input: x.input + y.input,
      cacheRead: x.cacheRead + y.cacheRead,
      cacheWrite: x.cacheWrite + y.cacheWrite,
      output: x.output + y.output,
    });
    sums.set(key, { tokens: plus(previous.tokens, tokens), cost: plus(previous.cost, cost) });
  }
  const rates = new Map<string, ModelRates>();
  for (const [key, { tokens, cost }] of sums) {
    if (ambiguous.has(key) || cost.output === 0 || tokens.output === 0) continue;
    const rate = (kind: keyof UsageCategoryCost) =>
      tokens[kind] > 0 ? cost[kind] / tokens[kind] : null;
    rates.set(key, {
      input: rate("input"),
      cacheRead: rate("cacheRead"),
      cacheWrite: rate("cacheWrite"),
      output: rate("output"),
    });
  }
  // Old projections omit driver identity. Only an unambiguous model can be priced by name.
  for (const [model, keys] of byModel) {
    if (keys.size !== 1) continue;
    const rate = rates.get([...keys][0]!);
    if (rate) rates.set(model, rate);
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
  driver: string | undefined,
): number | null {
  if (usage?.usageStatus !== "complete" || usage.models?.length !== 1) return null;
  const model = usage.models[0]!;
  const rate = rates.get(
    driver ? rateKey(driver === "claudeAgent" ? "claude" : driver, model) : model,
  );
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
  for (const kind of categories) {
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
  providers?: ReadonlyArray<Driver>,
): CostEstimate {
  let usd: number | null = null;
  let pricedTurns = 0;
  let unpricedTurns = 0;
  const drivers = new Map(providers?.map(({ id, driver }) => [id, driver]));
  for (const { turnTokenUsage: usage, promptDropped, providerThreadId } of turns ?? []) {
    if (promptDropped || usage?.localCommand) continue;
    const cost = turnCost(usage, rates, providerThreadId && drivers.get(providerThreadId));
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

type MeteredChat = {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly providerThreads?: ReadonlyArray<Driver>;
  readonly historyIncomplete?: boolean;
} & Partial<Pick<ThreadStructure, "messages" | "turnItems">>;

/** History pages restore local messages and items, but never their runs or provider turns. */
export function hasHistoryGap(chat: MeteredChat): boolean {
  if (chat.historyIncomplete) return true;
  const runs = new Set(chat.runs.map((run) => run.id));
  const turns = new Set(chat.providerTurns.map((turn) => turn.id));
  for (const item of chat.turnItems ?? []) {
    if (
      item.deferredWork !== undefined ||
      (item.runId != null && !runs.has(item.runId)) ||
      (item.providerTurnId != null && !turns.has(item.providerTurnId))
    )
      return true;
  }
  return chat.messages?.some(({ runId }) => runId != null && !runs.has(runId)) ?? false;
}

/** A loaded run can still lack the turn that would account for it. */
export function hasUsageGap(chat: MeteredChat): boolean {
  if (hasHistoryGap(chat)) return true;
  const runs = chat.runs.filter((run) => run.startedAt != null);
  if (runs.length > chat.providerTurns.length) return true;
  const attempts = new Set(chat.providerTurns.map((turn) => turn.runAttemptId));
  return runs.some((run) => run.activeAttemptId != null && !attempts.has(run.activeAttemptId));
}

export function chatCost(
  chat: MeteredChat | undefined,
  rates: ReadonlyMap<string, ModelRates>,
): CostEstimate {
  // T3 can start a premium run before the usage summary has a sample for its tier.
  // Provider turns don't carry the effective tier, so do not apply the base rate to this chat.
  const premium = chat?.runs.some((run) =>
    run.modelSelection?.options?.some(
      ({ id, value }) =>
        (id === "serviceTier" && value !== "default" && value !== "standard") ||
        (id === "fastMode" && value === true),
    ),
  );
  const cost = turnsCost(chat?.providerTurns, premium ? new Map() : rates, chat?.providerThreads);
  return chat && hasUsageGap(chat) ? { ...cost, complete: false } : cost;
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
    complete: pricedTurns > 0 && estimates.every((estimate) => estimate.complete),
  };
}
