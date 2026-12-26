import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { Clock3Icon, RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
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
  readonly phase: EnvironmentConnectionPhase | undefined;
  readonly retry: ReturnType<typeof runningProviderRetry>;
  readonly pendingMessageId: string | undefined;
  readonly unreadSteerId: string | undefined;
};

export function useChatConnectionNotice({ phase, retry, pendingMessageId, unreadSteerId }: Input): {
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
        : gt`The agent has not read your follow-up yet.`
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
  const activity = offline
    ? gt`This device is offline`
    : unavailable
      ? phase === "connecting" || phase === "reconnecting"
        ? gt`Reconnecting`
        : gt`Offline`
      : providerLabel;
  if (!offline && !providerLabel && !delivery) return { activity, banner: null };
  return {
    activity,
    banner: {
      id: "chat-connection",
      variant: offline || providerLabel ? "warning" : "info",
      group: "environment",
      icon: offline ? <WifiOffIcon /> : providerLabel ? <RefreshCwIcon /> : <Clock3Icon />,
      title: offline
        ? gt`This device is offline`
        : (providerLabel ??
          (pendingMessageId
            ? gt`Message delivery not confirmed`
            : gt`Waiting for the agent to read your follow-up`)),
      description: offline
        ? (delivery ??
          providerLabel ??
          gt`Cloud agents may stop responding until the network returns.`)
        : providerLabel || pendingMessageId
          ? delivery
          : undefined,
    },
  };
}
