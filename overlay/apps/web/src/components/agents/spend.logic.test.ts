import type { UsageBucket } from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { modelRates, turnsCostUsd } from "./spend.logic";

type Usage = NonNullable<Parameters<typeof turnsCostUsd>[0][number]["turnTokenUsage"]>;

const bucket = (model: string, output: number, cost: number) =>
  ({
    model,
    totals: {
      uncachedInputTokens: 1_000_000,
      cachedInputTokens: 10_000_000,
      cacheCreationTokens: 1_000_000,
      outputTokens: output,
      reasoningTokens: 0,
    },
    categoryCostUsd: { input: 4, cacheRead: 2, cacheWrite: 8, output: cost },
  }) as unknown as UsageBucket;

const turn = (models: ReadonlyArray<string> | undefined) => ({
  turnTokenUsage: {
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "complete",
    models,
    inputTokens: 100_000,
    cachedInputTokens: 80_000,
    cacheCreationTokens: 15_000,
    outputTokens: 2_000,
  } as Usage,
});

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
});

describe("turnsCostUsd", () => {
  it("counts new, reread and saved context at their own prices", () => {
    // 5,000 new + 80,000 reread + 15,000 saved + 2,000 written
    expect(turnsCostUsd([turn(["opus"])], rates)).toBeCloseTo(0.02 + 0.016 + 0.12 + 0.04);
  });

  it("says nothing without a known price", () => {
    expect(turnsCostUsd([turn(["other"]), turn(undefined), {}], rates)).toBeNull();
    expect(turnsCostUsd([], rates)).toBeNull();
  });
});
