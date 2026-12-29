import { createFileRoute } from "@tanstack/react-router";

import { app } from "#/app.config";

/**
 * Where account deletion lands (`account.delete`). Public: the User is
 * signed out by now.
 */
export const Route = createFileRoute("/goodbye")({
	component: Goodbye,
});

function Goodbye() {
	return (
		<section className="flex flex-col gap-4" data-testid="goodbye">
			<h1 className="font-heading text-2xl font-semibold tracking-tight">
				Your account is deleted
			</h1>
			<p className="max-w-prose text-muted-foreground">
				Your Comp Points stay in the Market with no link to you. Your homelab
				sign-in stays.
			</p>
			<a
				className="font-semibold text-primary underline-offset-4 hover:underline"
				href="/"
			>
				Back to {app.displayName}
			</a>
		</section>
	);
}
