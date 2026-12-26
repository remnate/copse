import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { lowUsageLimit } from "./lowUsageLimit";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const window = (id: string, kind: string, usedPercent: number, resetsAt = "2026-12-25T12:00:00Z") =>
  ({ id, kind, label: id, usedPercent, resetsAt }) as never;
const provider = (windows: ReadonlyArray<never>) =>
  ({
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    usageLimits: { checkedAt: "2026-12-25T09:59:00Z", windows },
  }) as unknown as ServerProvider;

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
