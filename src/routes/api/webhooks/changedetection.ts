import { createFileRoute } from "@tanstack/react-router";

import { handleCdioWebhook } from "#/server/sources/webhook.server";

/**
 * POST /api/webhooks/changedetection (contracts/api-routes.md): a bearer
 * CDIO_WEBHOOK_TOKEN compared in constant time, then `cdio.notification`.
 * changedetection.io has no Authentik identity, so this route checks its
 * own token instead of `appAuth.handleApi` (plan.md, Complexity Tracking).
 */
export const Route = createFileRoute("/api/webhooks/changedetection")({
	server: {
		handlers: {
			POST: ({ request }) => handleCdioWebhook(request),
		},
	},
});
