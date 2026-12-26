import { createFileRoute } from "@tanstack/react-router";

import { app } from "#/app.config";
import { InboxScreen } from "#/components/inbox/inbox-screen";
import { ResearchPanel } from "#/components/research/research-panel";

/**
 * One Recruiter Thread: the recruiter's mail, the extracted fields, the
 * Draft with Send, Edit and Ignore, and Company Research. On a desk the
 * list stays beside it; on a phone the thread has the page.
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
			research={(thread) => <ResearchPanel threadId={thread.id} />}
		/>
	);
}
