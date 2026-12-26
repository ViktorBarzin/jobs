import { createFileRoute } from "@tanstack/react-router";

import { AgentsGuide } from "#/components/agents/agents-guide";

/** The public guide for agents: API Keys, MCP, REST and the OpenAPI link (spec 003 `agents.guide`). */
export const Route = createFileRoute("/agents")({
	head: () => ({ meta: [{ title: "Agents · Jobs" }] }),
	component: AgentsGuide,
});
