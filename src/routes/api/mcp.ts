import { createFileRoute } from "@tanstack/react-router";

import { handleMcp, mcpMethodNotAllowed } from "#/server/agent/mcp.server";

/**
 * /api/mcp: the MCP tools over stateless Streamable HTTP with JSON answers
 * (spec 003 `api.mcp`). POST only: GET (a server-sent stream) and DELETE
 * (ending a session) answer 405, since a stateless server has neither.
 */
export const Route = createFileRoute("/api/mcp")({
	server: {
		handlers: {
			POST: ({ request }) => handleMcp(request),
			GET: mcpMethodNotAllowed,
			DELETE: mcpMethodNotAllowed,
		},
	},
});
