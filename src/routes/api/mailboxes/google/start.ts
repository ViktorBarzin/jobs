import { createFileRoute } from "@tanstack/react-router";

import { handleGoogleStart } from "#/server/mail/google-routes.server";

/**
 * GET /api/mailboxes/google/start (contracts/api-routes.md): writes an
 * oauth_states row and 302s to Google's consent screen with PKCE;
 * `historyMonths` 0 skips the History Scan (`history.skip`). Closed Gmail
 * connect (GMAIL_CONNECT=off or 100 grants) goes back to Settings with
 * `?gmail=closed`.
 */
export const Route = createFileRoute("/api/mailboxes/google/start")({
	server: {
		handlers: {
			GET: ({ request }) => handleGoogleStart(request),
		},
	},
});
