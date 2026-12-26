import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { Clock3Icon, RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

// The desktop server can still be connected to the UI when the provider has
// lost its stream. Only a live retry from this run's root belongs to this chat.
export function runningProviderRetry(
  structure: Pick<ThreadStructure, "turnItems"> & {
    readonly runs: ReadonlyArray<Pick<ThreadStructure["runs"][number], "id" | "rootNodeId">>;
  },
  activeRunId: RunId | null,
) {
  if (activeRunId === null) return null;
  const root = structure.runs.findLast((run) => run.id === activeRunId)?.rootNodeId;
  if (root == null) return null;
  const item = structure.turnItems.findLast(
    (row) =>
      row.runId === activeRunId &&
      row.nodeId === root &&
      row.type === "error" &&
      row.retry !== undefined,
  );
  if (item?.type !== "error" || !item.retry || item.status !== "running") return null;
  const { attempt, maxAttempts } = item.retry;
  return {
    connection: item.failure.class === "transport_error",
    progress: maxAttempts === null ? String(attempt) : `${attempt}/${maxAttempts}`,
  };
}

function subscribeToNetwork(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

const offlineSnapshot = () => navigator.onLine === false;

type Input = {
  readonly runKey?: string | null;
  readonly revision?: string | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly phase: EnvironmentConnectionPhase | undefined;
  readonly retry: ReturnType<typeof runningProviderRetry>;
  readonly pendingMessageId: string | undefined;
  readonly unreadSteerId: string | undefined;
};

export function useChatConnectionNotice({
  phase,
  retry,
  pendingMessageId,
  unreadSteerId,
  runKey,
  revision,
  onStop,
}: Input): {
  readonly activity: string | null;
  readonly banner: ComposerBannerStackItem | null;
} {
  const gt = useGT();
  const offline = useSyncExternalStore(subscribeToNetwork, offlineSnapshot);
  const pending = pendingMessageId ?? unreadSteerId;
  // Acknowledging a send and reading a steer are separate events. A slow
  // command can delay reading a steer even when the network is healthy.
  const delayed = useDelayedStatus(
    pending ?? "",
    pending ? true : null,
    pendingMessageId ? 5_000 : 15_000,
  );
  const delivery =
    pending && (offline || retry || delayed)
      ? pendingMessageId
        ? gt`Waiting for delivery confirmation. Do not resend yet.`
        : gt`The agent has not confirmed your follow-up yet.`
      : undefined;
  const unavailable = phase !== undefined && phase !== "connected" && phase !== "available";
  // Preserve the environment's own retry, sign-in and approval actions.
  // An offline hint alone must not block a local model, a LAN session or Stop.
  const providerLabel =
    !unavailable && retry
      ? retry.connection
        ? gt`Reconnecting to provider (${{ progress: retry.progress }})`
        : gt`Retrying provider (${{ progress: retry.progress }})`
      : null;
  // The device can come back before the remote model. Only watch the run
  // that lost its connection, until its next update or a change of thread.
  const lost = offline || phase === "reconnecting" || retry?.connection === true;
  const [interrupted, setInterrupted] = useState<{
    key: string;
    revision: string | undefined;
  } | null>(null);
  if (lost && runKey && (interrupted?.key !== runKey || interrupted.revision !== revision)) {
    setInterrupted({ key: runKey, revision });
  } else if (interrupted && (interrupted.key !== runKey || interrupted.revision !== revision)) {
    setInterrupted(null);
  }
  const watching =
    interrupted !== null && interrupted.key === runKey && interrupted.revision === revision;
  const watchKey = watching && !offline && !unavailable ? runKey : null;
  // Reset the key on any progress, bypassing the minimum display time for the Stop action.
  const stalled = useDelayedStatus(watchKey ?? "", watchKey ? true : null, 15_000);
  const slowSteer = !!delayed && !!unreadSteerId && !pendingMessageId;
  const needsRecovery = !offline && !unavailable && !pendingMessageId && (stalled || slowSteer);
  const stalledLabel =
    stalled && !delivery && !providerLabel ? gt`No new activity since reconnecting` : null;
  const activity = offline
    ? gt`This device is offline`
    : unavailable
      ? phase === "connecting" || phase === "reconnecting"
        ? gt`Reconnecting`
        : gt`Offline`
      : (providerLabel ??
        stalledLabel ??
        (slowSteer ? gt`Waiting for delivery confirmation` : null));
  if (!offline && !providerLabel && !delivery && !stalledLabel) return { activity, banner: null };
  return {
    activity,
    banner: {
      id: "chat-connection",
      variant: offline || providerLabel || needsRecovery ? "warning" : "info",
      group: "environment",
      icon: offline ? <WifiOffIcon /> : providerLabel ? <RefreshCwIcon /> : <Clock3Icon />,
      title: offline
        ? gt`This device is offline`
        : (providerLabel ??
          stalledLabel ??
          (pendingMessageId
            ? gt`Message delivery not confirmed`
            : gt`Waiting for the agent to confirm your follow-up`)),
      actions:
        needsRecovery && onStop ? (
          <Button size="xs" variant="ghost" onClick={onStop}>{gt`Stop current turn`}</Button>
        ) : undefined,
      description:
        needsRecovery && onStop
          ? unreadSteerId
            ? gt`Stopping may cancel your follow-up. Check the chat before sending it again.`
            : gt`If the agent is stuck, stop this turn before trying again.`
          : offline
            ? (delivery ??
              providerLabel ??
              gt`Cloud agents may stop responding until the network returns.`)
            : providerLabel || pendingMessageId
              ? delivery
              : undefined,
    },
  };
}
