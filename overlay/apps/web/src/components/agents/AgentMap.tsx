import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { NetworkIcon } from "lucide-react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { AgentElapsed } from "../chat/AgentElapsed";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RelativeTime } from "../RelativeTime";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  resolveWorkingStartedAt,
} from "../Sidebar.logic";
import {
  AGENT_NODE_HEIGHT,
  AGENT_NODE_WIDTH,
  type AgentMapLayout,
  type AgentMapNode,
} from "./agentMap.logic";

export type AgentMapProviders = ReadonlyMap<
  string,
  ReadonlyMap<
    string,
    Pick<
      ProviderInstanceEntry,
      "driverKind" | "displayName" | "accentColor" | "acpRegistryAgentId" | "acpRegistryIconUrl"
    >
  >
>;

export function AgentMap({
  layout,
  providers,
}: {
  readonly layout: AgentMapLayout<EnvironmentThreadShell>;
  readonly providers: AgentMapProviders;
}) {
  return (
    <div className="relative" style={{ width: layout.width, height: layout.height }}>
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0"
        fill="none"
        width={layout.width}
        height={layout.height}
      >
        {layout.edges.map((edge) => (
          <path
            key={edge.key}
            d={edge.path}
            strokeWidth={1.5}
            strokeDasharray={edge.kind === "fork" ? "4 4" : undefined}
            className={edge.running ? "stroke-info" : "stroke-muted-foreground/40"}
          />
        ))}
      </svg>
      {layout.nodes.map((node) => (
        <AgentNode
          key={node.key}
          node={node}
          provider={providers
            .get(node.thread.environmentId)
            ?.get(node.thread.modelSelection.instanceId)}
        />
      ))}
      {layout.nodes.map((node) =>
        node.leads ? <EnsembleButton key={node.key} node={node} /> : null,
      )}
    </div>
  );
}

/** Sits where the lines to the agent's team leave its card. */
function EnsembleButton({ node }: { readonly node: AgentMapNode<EnvironmentThreadShell> }) {
  const gt = useGT();
  const { thread } = node;
  const label = gt`Open ensemble: ${{ title: thread.title }}`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Link
          to="/agents"
          search={{ lead: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) }}
          aria-label={label}
          style={{ left: node.x + AGENT_NODE_WIDTH, top: node.y + AGENT_NODE_HEIGHT / 2 }}
          className="absolute flex size-6 -translate-1/2 items-center justify-center rounded-full border bg-card text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      <NetworkIcon aria-hidden className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

/** How the last run ended, for a thread with nothing new to report. */
function resolveFinishedLabel(status: string | undefined, resolve: MessageResolver) {
  switch (status) {
    case "completed":
      return resolve(THREAD_STATUS_TEXT.done);
    case "failed":
      return resolve(THREAD_STATUS_TEXT.failed);
    case "interrupted":
    case "cancelled":
      return resolve(THREAD_STATUS_TEXT.stopped);
    default:
      return null;
  }
}

function AgentNode({
  node,
  provider,
}: {
  readonly node: AgentMapNode<EnvironmentThreadShell>;
  readonly provider: ReturnType<NonNullable<ReturnType<AgentMapProviders["get"]>>["get"]>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread } = node;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const pill = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    },
  });
  const startedAt = node.running ? resolveWorkingStartedAt(thread) : null;
  const unlisted = node.unlistedSubagents;
  // A provider's own subagent has no run, so how it ended is unknown.
  const ended =
    thread.lineage.relationshipToParent === "subagent"
      ? gt({ context: "subagent that is no longer working" })`Finished`
      : gt({ context: "agent that has nothing to do" })`Idle`;
  const finished = resolveFinishedLabel(thread.latestRun?.status, m) ?? ended;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(threadRef)}
      draggable={false}
      style={{ left: node.x, top: node.y, width: AGENT_NODE_WIDTH, height: AGENT_NODE_HEIGHT }}
      className={cn(
        "absolute flex flex-col justify-center gap-1 rounded-lg border bg-card px-3 text-card-foreground no-underline outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        node.running ? "border-info/50" : "border-border",
      )}
    >
      <span className="flex min-w-0 items-center gap-2 text-sm">
        {provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driverKind}
            displayName={provider.displayName}
            accentColor={provider.accentColor}
            acpRegistryAgentId={provider.acpRegistryAgentId}
            acpRegistryIconUrl={provider.acpRegistryIconUrl}
            size="compact"
          />
        ) : null}
        <span dir="auto" className="min-w-0 flex-1 truncate font-medium">
          {thread.title}
        </span>
        {unlisted > 0 ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <T>
              Subagents: <Var>{unlisted}</Var>
            </T>
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            pill?.dotClass ?? "bg-muted-foreground/40",
          )}
        />
        <span className={cn("shrink-0", pill?.colorClass)}>{pill ? m(pill.label) : finished}</span>
        <span className="min-w-0 flex-1 truncate">{thread.modelSelection.model}</span>
        <span className="shrink-0">
          {startedAt === null ? (
            <RelativeTime timestamp={thread.updatedAt} />
          ) : (
            <AgentElapsed compact agent={{ status: "running", startedAt, completedAt: null }} />
          )}
        </span>
      </span>
    </Link>
  );
}
