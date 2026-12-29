/**
 * A Recruiter Thread's Fit against the User's Brief (spec 002 `fit.label`):
 * a chip, Fit in blue, Maybe neutral, Not a fit in red, with its one-line
 * reason beside it. Nothing shows for a thread with no Fit.
 */
import type { InboxThread } from "#/server/inbox/inbox.functions";
import { fitName } from "./format";

const TONES: Record<NonNullable<InboxThread["fit"]>, string> = {
	fit: "bg-secondary text-primary",
	maybe: "bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]",
	not_fit: "bg-destructive/10 text-destructive",
};

export function FitChip({
	fit,
	reason,
	wrap = false,
}: {
	fit: InboxThread["fit"];
	reason: string | null;
	/** The whole reason on as many lines as it needs; one truncated line otherwise. */
	wrap?: boolean;
}) {
	if (!fit) return null;
	return (
		<p
			data-testid="fit"
			data-fit={fit}
			className={`flex min-w-0 items-baseline gap-2 text-xs ${wrap ? "" : "whitespace-nowrap"}`}
		>
			<b
				className={`shrink-0 rounded-full px-2 py-0.5 font-heading font-semibold ${TONES[fit]}`}
			>
				{fitName(fit)}
			</b>
			{reason ? (
				<span
					data-testid="fit-reason"
					className={`min-w-0 text-muted-foreground ${wrap ? "" : "truncate"}`}
				>
					{reason}
				</span>
			) : null}
		</p>
	);
}
