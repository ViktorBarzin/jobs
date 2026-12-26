import { createFileRoute } from "@tanstack/react-router";

import { openApiDocument } from "#/server/agent/openapi.server";
import { publicBaseUrl } from "#/server/env.server";

/**
 * GET /api/v1/openapi.json: the OpenAPI 3.1 document (spec 003 `api.rest`).
 * Public: it holds no data.
 */
export const Route = createFileRoute("/api/v1/openapi.json")({
	server: {
		handlers: {
			GET: ({ request }) =>
				Response.json(
					openApiDocument(publicBaseUrl() ?? new URL(request.url).origin),
					{
						headers: { "cache-control": "no-cache" },
					},
				),
		},
	},
});
