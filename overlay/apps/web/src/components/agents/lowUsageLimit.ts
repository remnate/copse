import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { planUsageWindows, remainingPercent, windowLimitsModel } from "@t3tools/shared/usageLimits";

type LimitedProvider = Pick<ServerProvider, "driver" | "usageLimits">;

/** At this share left, a team of agents may not finish. */
const LOW_LIMIT_PERCENT = 25;

const hasReset = ({ resetsAt }: ServerProviderUsageWindow, now: number) =>
  resetsAt !== undefined && Date.parse(resetsAt) <= now;

/** Null once the window has reset and the server has not read the new numbers yet. */
const leftIn = (window: ServerProviderUsageWindow, now: number) =>
  hasReset(window, now) ? null : remainingPercent(window);

/** The allowance of one account that runs out first, if it is low. */
export function lowUsageLimit(
  provider: LimitedProvider | undefined,
  model: string | null,
  now: number,
) {
  const [lowest] = planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? [])
    .filter((window) => windowLimitsModel(window, model))
    .flatMap((window) => {
      const left = leftIn(window, now);
      return left === null ? [] : [{ window, left }];
    })
    .toSorted((a, b) => a.left - b.left);
  return lowest !== undefined && lowest.left <= LOW_LIMIT_PERCENT ? lowest : null;
}
