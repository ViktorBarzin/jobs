import { createFileRoute } from "@tanstack/react-router";

import { handleGoogleCallback } from "#/server/mail/google-routes.server";

/**
 * GET /api/mailboxes/google/callback (contracts/api-routes.md): checks the
 * state, exchanges the code once, stores the encrypted refresh token and
 * queues the History Scan, then sends the browser back to Mailboxes with
 * `?gmail=connected`, `denied`, `closed`, `scopes` or `error`.
 */
export const Route = createFileRoute("/api/mailboxes/google/callback")({
	server: {
		handlers: {
			GET: ({ request }) => handleGoogleCallback(request),
		},
	},
});
