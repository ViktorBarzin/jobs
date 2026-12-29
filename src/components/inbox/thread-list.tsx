/**
 * The queue of Recruiter Threads, as the Tide mock's left pane: company and
 * age, the role, the Fit with its reason, the recruiter and agency or
 * in-house, and the state ("Sends at 11:12" for a scheduled Auto Probe),
 * with waiting Drafts in blue. The open thread has the inset blue edge.
 */
import { Link } from "@tanstack/react-router";

import type { InboxThread } from "#/server/inbox/inbox.functions";
import { FitChip } from "./fit-chip";
import { age, isWaiting, stateLabel } from "./format";

export function ThreadList({
	threads,
	selectedId,
	timeZone,
}: {
	threads: InboxThread[];
	selectedId: string | null;
	/** The User's, for "Sends at". */
	timeZone: string;
}) {
	return (
		<ul data-testid="inbox-threads" aria-label="Recruiter Threads">
			{threads.map((thread) => (
				<ThreadRow
					key={thread.id}
					thread={thread}
					selected={thread.id === selectedId}
					timeZone={timeZone}
				/>
			))}
		</ul>
	);
}

function ThreadRow({
	thread,
	selected,
	timeZone,
}: {
	thread: InboxThread;
	selected: boolean;
	timeZone: string;
}) {
	const waiting = isWaiting(thread.draft);
	return (
		<li className="border-b border-border last:border-b-0">
			<Link
				to="/inbox/$threadId"
				params={{ threadId: thread.id }}
				aria-current={selected ? "true" : undefined}
				data-testid="inbox-thread"
				className={`block px-4 py-3.5 transition-colors hover:bg-muted/60 md:px-5 ${
					selected ? "bg-muted md:shadow-[inset_4px_0_var(--primary)]" : ""
				}`}
			>
				<div className="flex items-baseline justify-between gap-3">
					<b className="min-w-0 truncate font-heading text-lg">
						{thread.companyName ?? thread.subject}
					</b>
					<small
						className="shrink-0 text-muted-foreground"
						suppressHydrationWarning
					>
						{age(thread.lastRecruiterMessageAt)}
					</small>
				</div>
				<div className="truncate">{thread.roleTitle ?? thread.subject}</div>
				{thread.fit ? (
					<div className="mt-1">
						<FitChip fit={thread.fit} reason={thread.fitReason} />
					</div>
				) : null}
				<div className="mt-1 flex justify-between gap-3 text-xs text-muted-foreground">
					<span className="min-w-0 truncate">
						{thread.recruiterName} ·{" "}
						{thread.recruiterKind === "agency" ? "Agency" : "In-house"}
					</span>
					<span
						suppressHydrationWarning
						data-testid="thread-row-state"
						className={`shrink-0 ${
							thread.draft?.state === "failed"
								? "font-semibold text-destructive"
								: waiting
									? "font-semibold text-primary"
									: ""
						}`}
					>
						{stateLabel(thread, timeZone)}
					</span>
				</div>
			</Link>
		</li>
	);
}
