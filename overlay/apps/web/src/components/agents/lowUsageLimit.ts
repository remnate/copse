import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { planUsageWindows, remainingPercent, windowLimitsModel } from "@t3tools/shared/usageLimits";

type LimitedProvider = Pick<ServerProvider, "driver" | "usageLimits">;
type EnsembleProvider = LimitedProvider & Pick<ServerProvider, "instanceId" | "enabled">;

/** At this share left, a team of agents may not finish. */
const LOW_LIMIT_PERCENT = 25;

/** The allowance of one account that runs out first, if it is low. */
export function lowUsageLimit(
  provider: LimitedProvider | undefined,
  model: string | null,
  now: number,
) {
  const windows = planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? []);
  // With rolling Claude allowances, the monthly spend cap covers only extra usage.
  const hasClaudePlan =
    provider?.driver === "claudeAgent" &&
    windows.some(({ id }) => id === "five_hour" || id === "seven_day");
  let lowest: { window: ServerProviderUsageWindow; left: number } | null = null;
  for (const window of windows) {
    if (
      (hasClaudePlan && window.id === "monthly_spend") ||
      window.overageAllowed ||
      (window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now) ||
      !windowLimitsModel(window, model) ||
      (window.modelIds && (model === null || !window.modelIds.includes(model))) ||
      (window.providerIds && !window.providerIds.includes(model?.split("/")[0] ?? ""))
    ) {
      continue;
    }
    const left = remainingPercent(window);
    if (left <= LOW_LIMIT_PERCENT && (lowest === null || left < lowest.left)) {
      lowest = { window, left };
    }
  }
  return lowest;
}

/** The Codex ensemble skill pairs the Astra lead with a fixed Opus implementer. */
export function lowEnsembleUsageLimit(
  providers: ReadonlyArray<EnsembleProvider>,
  lead: ModelSelection,
  now: number,
) {
  const account = (id: string) =>
    providers.find((provider) => provider.enabled && provider.instanceId === id);
  const leadLimit = lowUsageLimit(account(lead.instanceId), lead.model, now);
  const mixed = lead.instanceId === "codex" && lead.model === "gpt-6.3-astra";
  if (mixed) {
    const opusModel = "claude-opus-5-6";
    const opus = lowUsageLimit(account("claudeAgent"), opusModel, now);
    if (opus && (!leadLimit || opus.left < leadLimit.left)) return { ...opus, label: opusModel };
  }
  return leadLimit && { ...leadLimit, label: lead.model };
}
