import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShells } from "../../state/entities";
import { PageEmptyState } from "../PageEmptyState";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { AgentMap } from "./AgentMap";
import {
  layoutAgentMap,
  recentFamilyRoots,
  type AgentMapView as AgentMapViewName,
} from "./agentMap.logic";
import { EnsemblePage } from "./EnsemblePage";

/** Holds one chat's finished subagents in the thread rows while it is mounted. */
function LoadThreadFamily({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  useOpenThreadFamily(threadRef, true);
  return null;
}

export function AgentMapPage() {
  const { lead, view } = useSearch({ from: "/_chat/agents" });
  const leadRef = lead === undefined ? null : parseScopedThreadKey(lead);
  // The page keeps typed text, which must not follow to another lead.
  return leadRef === null ? (
    <AgentMapView view={view ?? "running"} />
  ) : (
    <EnsemblePage key={lead} leadRef={leadRef} />
  );
}

function AgentMapView({ view }: { readonly view: AgentMapViewName }) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const providers = useAtomValue(sidebarProviderEntriesAtom);
  const layout = layoutAgentMap(threads, view);

  return (
    <SidebarInset
      {...workspaceAreaProps("agents", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {view === "recent"
        ? recentFamilyRoots(threads).map((thread) => {
            const threadRef = scopeThreadRef(thread.environmentId, thread.id);
            return <LoadThreadFamily key={scopedThreadKey(threadRef)} threadRef={threadRef} />;
          })
        : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Agent map breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Agent map</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            <T>
              Running: <Var>{layout.runningCount}</Var>
            </T>
            {layout.needsYouCount > 0 ? (
              <span className="ms-3 text-warning-foreground">
                <T>
                  Need you: <Var>{layout.needsYouCount}</Var>
                </T>
              </span>
            ) : null}
          </span>
          <ToggleGroup
            aria-label={gt`Which agents to show`}
            value={[view]}
            onValueChange={(next) => {
              if (next[0] === "running" || next[0] === "recent") {
                void navigate({ to: "/agents", search: { view: next[0] }, replace: true });
              }
            }}
          >
            <Toggle value="running">
              <T context="agents at work now">Running</T>
            </Toggle>
            <Toggle value="recent">
              <T context="agents at work now and finished ones">Recent</T>
            </Toggle>
          </ToggleGroup>
        </WorkspacePageHeader>
        {layout.nodes.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <PageEmptyState
              icon={<NetworkIcon />}
              title={view === "running" ? gt`No agents are running` : gt`No linked agents yet`}
              description={gt`When an agent starts subagents, they appear here linked to it.`}
            />
          </div>
        ) : (
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex w-max min-w-full flex-col gap-6 p-6">
              <AgentMap layout={layout} providers={providers} />
              <p className="text-xs text-muted-foreground">
                <T>Solid line: subagent. Dashed line: fork of a chat.</T>
                {layout.hiddenTrees > 0 ? (
                  <span className="ms-2">
                    <T>
                      Older groups not shown: <Var>{layout.hiddenTrees}</Var>
                    </T>
                  </span>
                ) : null}
              </p>
            </div>
          </ScrollArea>
        )}
      </div>
    </SidebarInset>
  );
}
