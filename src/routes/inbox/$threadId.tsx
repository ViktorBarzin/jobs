import { createFileRoute } from "@tanstack/react-router";

import { app } from "#/app.config";
import { InboxScreen } from "#/components/inbox/inbox-screen";

/**
 * One Recruiter Thread: the action row (Draft reply, Decline, Company
 * Research), the Draft with Send, Edit and Ignore and the research report
 * under it, then the recruiter's mail and the extracted fields. On a desk
 * the list stays beside it; on a phone the thread has the page.
 */
export const Route = createFileRoute("/inbox/$threadId")({
	component: Thread,
});

function Thread() {
	const { threadId } = Route.useParams();
	const { shell } = Route.useRouteContext();
	return (
		<InboxScreen
			threadId={threadId}
			pollMs={shell.realtime ? false : app.pollMs}
		/>
	);
}
