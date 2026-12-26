import { createFileRoute } from "@tanstack/react-router";

import { handleRest } from "#/server/agent/rest.server";

/**
 * /api/v1/*: the REST operations of the registry (spec 003 `api.rest`).
 * A Jobs API Key or an Authentik JWT in the Authorization header; the
 * OpenAPI document at /api/v1/openapi.json lists every operation.
 */
function handle({ request }: { request: Request }): Promise<Response> {
	return handleRest(request);
}

export const Route = createFileRoute("/api/v1/$")({
	server: {
		handlers: { GET: handle, POST: handle, PUT: handle, DELETE: handle },
	},
});
