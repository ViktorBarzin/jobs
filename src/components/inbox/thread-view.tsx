/**
 * One Recruiter Thread, as the Tide mock's reader (`inbox.thread-actions`):
 * the company, who wrote and when, its Fit with the reason and, with no
 * Draft open, why (Replied, Ignored, History). Then the action row (Draft
 * reply, Decline, Company Research), the Draft with its bar and the
 * Company Research report right under it, and below them the recruiter's
 * mail and the extracted fields (Comp is always shown, "not stated" when
 * missing). The Floor never reaches this page (`profile.floor-private`).
 */
import { Link } from "@tanstack/react-router";

import {
	ResearchAsk,
	ResearchPanel,
	useCompanyResearch,
} from "#/components/research/research-panel";
import { hasAmount } from "#/lib/pay";
import type {
	InboxLlmError,
	ThreadDetail,
	ThreadMessageView,
} from "#/server/inbox/inbox.functions";
import { type DraftAction, DraftCard } from "./draft-card";
import { FitChip } from "./fit-chip";
import { age, compLine, levelLabel, remoteName } from "./format";
import { MessageBody } from "./message-body";
import { ThreadActions } from "./thread-actions";

export function ThreadView({
	thread,
	timeZone,
	llmError,
	onDone,
}: {
	thread: ThreadDetail;
	/** The User's, for "Sends at". */
	timeZone: string;
	/** The Inbox's last LLM Key error; it ends the action row's wait. */
	llmError: InboxLlmError | null;
	onDone: (action: DraftAction) => void;
}) {
	const research = useCompanyResearch(thread.id);
	const comp = compLine(thread.statedPay);
	const fields: [string, string][] = [
		["Role", thread.roleTitle ?? "not stated"],
		["Level", levelLabel(thread.level)],
		["Location", thread.location ?? "not stated"],
		["Remote", remoteName(thread.remotePolicy)],
		["Stack", thread.stack.length > 0 ? thread.stack.join(", ") : "not stated"],
		["Comp", comp],
	];
	const last = thread.messages.at(-1);
	// On a phone the Draft's bar is fixed over the end of the page; this
	// keeps the fields under the Draft clear of it.
	const clearBar = thread.draft ? " pb-28" : "";
	return (
		<article
			className={`rounded-xl bg-card p-3.5 ring-1 ring-foreground/10 md:animate-in md:fade-in md:slide-in-from-bottom-1 md:px-7 md:py-6${clearBar}`}
			data-testid="thread-view"
		>
			<Link
				to="/"
				className="mb-2 inline-block py-1.5 font-semibold text-primary lg:hidden"
			>
				← Inbox
			</Link>
			<h2 className="font-heading text-lg font-semibold mb-1">
				{thread.companyName ?? thread.subject}
			</h2>
			<div className="text-sm text-muted-foreground">
				{thread.recruiterName} ·{" "}
				{thread.recruiterKind === "agency" ? "Agency" : "In-house"}
				{last ? (
					<span suppressHydrationWarning> · {age(last.at)} ago</span>
				) : null}
			</div>
			{thread.fit ? (
				<div className="mt-2">
					<FitChip fit={thread.fit} reason={thread.fitReason} wrap />
				</div>
			) : null}
			{thread.draft ? null : (
				<p
					className="mt-2 text-sm text-muted-foreground"
					data-testid="thread-state"
				>
					{closedLine(thread)}
				</p>
			)}
			<ThreadActions
				key={thread.id}
				thread={thread}
				llmError={llmError}
				research={<ResearchAsk research={research} />}
			/>
			{thread.draft ? (
				<DraftCard
					key={`${thread.draft.id}:${thread.draft.state}:${thread.draft.body}`}
					draft={thread.draft}
					comp={comp}
					timeZone={timeZone}
					onDone={onDone}
				/>
			) : null}
			<ResearchPanel research={research} />
			<Messages messages={thread.messages} />
			<dl className="my-2.5 flex flex-wrap gap-x-3 gap-y-1 border-y border-border py-2 text-[13px] md:my-4.5 md:grid md:grid-cols-[2fr_1fr_1fr] md:gap-2.5 md:py-3.5 md:text-[15px]">
				{fields.map(([name, value]) => (
					<div key={name} className={name === "Comp" ? "w-full md:w-auto" : ""}>
						<dt className="mr-1 inline text-[13px] text-muted-foreground md:block">
							{name}
						</dt>
						<dd className="inline font-semibold md:block">{value}</dd>
					</div>
				))}
			</dl>
			{hasAmount(thread.statedPay) ? (
				<p className="text-sm font-semibold text-primary">
					Comp Point recorded ·{" "}
					<Link to="/market" className="underline-offset-4 hover:underline">
						Compare band ↗
					</Link>
				</p>
			) : null}
		</article>
	);
}

function closedLine(thread: ThreadDetail): string {
	const latest = thread.drafts[0];
	if (latest?.state === "sent") return "Replied.";
	if (latest?.state === "ignored") return "Ignored.";
	if (thread.state === "history") return "History: no Draft.";
	return "No Draft for this thread.";
}

function Messages({ messages }: { messages: ThreadMessageView[] }) {
	const shown = messages.slice(-3);
	const hidden = messages.length - shown.length;
	return (
		<div className="mt-3 space-y-3 md:mt-4">
			{hidden > 0 ? (
				<p className="text-xs text-muted-foreground">
					{hidden} earlier message{hidden === 1 ? "" : "s"}
				</p>
			) : null}
			{shown.map((message) => (
				<div key={message.id} data-testid="thread-message">
					{messages.length > 1 ? (
						<p className="text-xs font-semibold text-muted-foreground">
							{message.direction === "out" ? "You" : message.fromName}
						</p>
					) : null}
					<MessageBody text={message.bodyText} />
				</div>
			))}
		</div>
	);
}
