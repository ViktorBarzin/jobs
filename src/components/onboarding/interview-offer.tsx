/**
 * The end of onboarding (`interview.entry`): for a User with an LLM back
 * end, an offer to start the Setup Interview, or to go on to the Inbox.
 */
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import { Button } from "@viktorbarzin/ui";
import { startInterview } from "#/server/interview/interview.functions";

export function InterviewOffer() {
	const router = useRouter();
	const start = useMutation({
		mutationFn: () => startInterview(),
		onSuccess: (result) =>
			router.navigate({ to: result.ok ? "/settings/brief" : "/" }),
	});
	return (
		<div className="flex flex-col gap-4" data-testid="interview-offer">
			<h2 className="font-heading text-lg font-semibold">Write your Brief</h2>
			<p className="text-sm text-muted-foreground">
				A few rounds of questions, then a Brief to edit. Fit is judged against
				it.
			</p>
			{start.isError ? (
				<p role="alert" className="text-sm text-destructive">
					Could not start. Try again.
				</p>
			) : null}
			<div className="flex flex-wrap gap-2">
				<Button
					size="lg"
					onClick={() => start.mutate()}
					disabled={start.isPending}
				>
					{start.isPending ? "Starting..." : "Start Setup Interview"}
				</Button>
				<Button
					size="lg"
					variant="ghost"
					onClick={() => router.navigate({ to: "/" })}
				>
					Not now
				</Button>
			</div>
		</div>
	);
}
