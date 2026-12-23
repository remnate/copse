import { createFileRoute } from "@tanstack/react-router";

import type { AgentMapView } from "../components/agents/agentMap.logic";
import { AgentMapPage } from "../components/agents/AgentMapPage";

export const Route = createFileRoute("/_chat/agents")({
  validateSearch: (raw: Record<string, unknown>): { readonly view?: AgentMapView } =>
    raw.view === "recent" ? { view: "recent" } : {},
  component: AgentMapPage,
});
