import { createFileRoute } from "@tanstack/react-router";

import type { AgentMapView } from "../components/agents/agentMap.logic";
import { AgentMapPage } from "../components/agents/AgentMapPage";

interface AgentsSearch {
  readonly view?: AgentMapView;
  /** The scoped key of the chat whose ensemble to show instead of the map. */
  readonly lead?: string;
}

export const Route = createFileRoute("/_chat/agents")({
  validateSearch: (raw: Record<string, unknown>): AgentsSearch => ({
    ...(raw.view === "recent" ? { view: "recent" as const } : {}),
    ...(typeof raw.lead === "string" && raw.lead.length > 0 ? { lead: raw.lead } : {}),
  }),
  component: AgentMapPage,
});
