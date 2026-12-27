import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { lowEnsembleUsageLimit, lowUsageLimit } from "./lowUsageLimit";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const window = (
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  usedPercent: number,
  resetsAt = "2026-12-25T12:00:00Z",
): ServerProviderUsageWindow => ({ id, kind, label: id, usedPercent, resetsAt });
const provider = (windows: ReadonlyArray<ServerProviderUsageWindow>, driver = "claudeAgent") => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  usageLimits: { checkedAt: "2026-12-25T09:59:00Z", windows },
});

const session = window("five_hour", "session", 53);
const weekly = window("seven_day", "weekly", 15);
const opusWeekly = window("seven_day_opus", "weekly", 90);

describe("lowUsageLimit", () => {
  it("finds the allowance that runs out first", () => {
    const low = provider([window("five_hour", "session", 80), weekly]);
    expect(lowUsageLimit(low, "claude-sonnet-5-6", NOW)?.left).toBe(20);
  });

  it("counts one model's share only for that model", () => {
    const limits = provider([session, weekly, opusWeekly]);
    expect(lowUsageLimit(limits, "claude-opus-5-6", NOW)?.left).toBe(10);
    expect(lowUsageLimit(limits, "claude-sonnet-5-6", NOW)).toBeNull();
  });

  it("does not count old numbers after the reset", () => {
    const old = window("five_hour", "session", 97, "2026-12-25T09:30:00Z");
    expect(lowUsageLimit(provider([old, weekly]), null, NOW)).toBeNull();
  });

  it("stays quiet while there is enough, or nothing is known", () => {
    expect(lowUsageLimit(provider([session, weekly]), null, NOW)).toBeNull();
    expect(lowUsageLimit(undefined, null, NOW)).toBeNull();
  });
});

describe("lowEnsembleUsageLimit", () => {
  const lead = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
  const codex = provider([window("primary", "session", 20)], "codex");

  it("warns about exhausted Opus while Astra has room", () => {
    const exhausted = { ...opusWeekly, usedPercent: 100 };
    const claude = provider([session, weekly, exhausted]);
    expect(lowEnsembleUsageLimit([codex, claude], lead, NOW)).toEqual({
      label: "claude-opus-5-6",
      left: 0,
      window: exhausted,
    });
  });

  it("keeps the lowest model's own window and reset time when both are low", () => {
    const primary = window("primary", "session", 95, "2026-12-25T11:00:00Z");
    const astra = provider([primary], "codex");
    expect(lowEnsembleUsageLimit([provider([opusWeekly]), astra], lead, NOW)).toEqual({
      label: "gpt-6.3-astra",
      left: 5,
      window: primary,
    });
    const shared = window("five_hour", "session", 99);
    expect(lowEnsembleUsageLimit([astra, provider([shared, opusWeekly])], lead, NOW)).toEqual({
      label: "claude-opus-5-6",
      left: 1,
      window: shared,
    });
  });

  it("ignores unrelated accounts, disabled providers and other models' windows", () => {
    const claude = provider([
      window("seven_day_sonnet", "weekly", 100),
      { ...session, usedPercent: 100, overageAllowed: true },
      { ...weekly, id: "unrelated", usedPercent: 99, providerIds: ["other"] },
      { ...weekly, usedPercent: 99, modelIds: ["claude-opus-5-5"] },
    ]);
    const other = { ...provider([opusWeekly]), instanceId: ProviderInstanceId.make("work") };
    const cursor = provider([window("totalPercentUsed", "monthly", 100)], "cursor");
    expect(lowEnsembleUsageLimit([codex, other, cursor, claude], lead, NOW)).toBeNull();
    const disabled = { ...provider([opusWeekly]), enabled: false };
    expect(lowEnsembleUsageLimit([codex, disabled], lead, NOW)).toBeNull();
  });

  it("checks the target even without lead usage and skips reset and fallback windows", () => {
    const expired = window("seven_day_opus", "weekly", 100, "2026-12-25T10:00:00Z");
    const spend = window("monthly_spend", "monthly", 100);
    const remaining = { ...session, usedPercent: 75, modelIds: ["claude-opus-5-6"] };
    const claude = provider([expired, spend, remaining]);
    expect(lowEnsembleUsageLimit([claude], lead, NOW)).toEqual({
      label: "claude-opus-5-6",
      left: 25,
      window: remaining,
    });
    const credits = window("individual", "other", 100);
    const astra = provider([window("primary", "session", 74), credits], "codex");
    expect(lowEnsembleUsageLimit([astra], lead, NOW)).toBeNull();
  });

  it("keeps a Claude-led plan scoped to the selected model", () => {
    const claude = provider([session, opusWeekly]);
    const sonnet = { instanceId: claude.instanceId, model: "claude-sonnet-5-6" };
    const astra = provider([window("primary", "session", 100)], "codex");
    expect(lowEnsembleUsageLimit([claude, astra], sonnet, NOW)).toBeNull();
    const limited = provider([window("five_hour", "session", 78)]);
    expect(lowEnsembleUsageLimit([limited, astra], sonnet, NOW)?.left).toBe(22);
  });
});
