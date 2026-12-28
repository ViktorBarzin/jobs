import { createFileRoute } from "@tanstack/react-router";

import { app } from "#/app.config";
import { InboxScreen } from "#/components/inbox/inbox-screen";

/**
 * The Inbox: Recruiter Threads with their Drafts, waiting first. On a desk
 * the first waiting thread opens beside the list; on a phone the list alone.
 */
export const Route = createFileRoute("/")({
	component: Inbox,
});

function Inbox() {
	const { shell } = Route.useRouteContext();
	// Other tabs' writes arrive over SSE; when the connection budget keeps
	// realtime off, the Inbox refetches every app.pollMs instead.
	return (
		<InboxScreen threadId={null} pollMs={shell.realtime ? false : app.pollMs} />
	);
}
