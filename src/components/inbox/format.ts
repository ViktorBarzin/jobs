/**
 * Small words and numbers the Inbox shows: a Recruiter Thread's age, its
 * state as the Tide mock names it, and the one-line Comp summary. Pure.
 */
import { levelName } from "#/lib/levels";
import { formatRange, payHeadline, type StatedPay } from "#/lib/pay";
import type { InboxDraft, InboxThread } from "#/server/inbox/inbox.functions";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "8m", "3h", "2d", "5w". */
export function age(iso: string, now = Date.now()): string {
	const ms = Math.max(0, now - new Date(iso).getTime());
	if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))}m`;
	if (ms < DAY) return `${Math.round(ms / HOUR)}h`;
	if (ms < 14 * DAY) return `${Math.round(ms / DAY)}d`;
	return `${Math.round(ms / (7 * DAY))}w`;
}

/** A Draft that waits for the User: waiting, or failed and shown like waiting. */
export function isWaiting(draft: Pick<InboxDraft, "state"> | null): boolean {
	return draft?.state === "waiting" || draft?.state === "failed";
}

export function draftKindName(kind: InboxDraft["kind"]): string {
	return kind === "probe" ? "Probe Reply" : "Follow-up Reply";
}

export function stateLabel(
	thread: Pick<InboxThread, "state" | "draft">,
): string {
	const { draft } = thread;
	if (draft?.state === "failed") return "Send failed";
	if (draft?.state === "sending") return "Sending";
	if (draft?.state === "waiting")
		return draft.kind === "probe" ? "Draft waiting" : "Follow-up waiting";
	switch (thread.state) {
		case "replied":
			return "Replied";
		case "ignored":
			return "Ignored";
		case "history":
			return "History";
		default:
			return "Waiting";
	}
}

/** "£120k to £140k base", the parts joined when there is no total; "not stated" when nothing is. */
export function compLine(pay: StatedPay | null): string {
	if (!pay) return "not stated";
	const currency = pay.currency ?? "GBP";
	const headline = payHeadline(pay);
	const parts = (
		[
			["bonus", pay.bonus],
			["equity", pay.equity],
		] as const
	)
		.map(([name, range]) => {
			const text = formatRange(range, currency);
			return text ? `${text} ${name}` : null;
		})
		.filter((part): part is string => part !== null);
	const all = [headline, ...(pay.total ? [] : parts)].filter(Boolean);
	return all.length > 0 ? all.join(", ") : "not stated";
}

export function remoteName(policy: InboxThread["remotePolicy"]): string {
	if (policy === "onsite") return "On-site";
	if (policy === "hybrid") return "Hybrid";
	if (policy === "remote") return "Remote";
	return "not stated";
}

export function levelLabel(level: string | null): string {
	return level ? levelName(level) : "not stated";
}

/** Waiting Drafts first, then newest recruiter message first. */
export function inboxOrder(threads: InboxThread[]): InboxThread[] {
	return [...threads].sort((a, b) => {
		const wait = Number(isWaiting(b.draft)) - Number(isWaiting(a.draft));
		if (wait !== 0) return wait;
		return b.lastRecruiterMessageAt.localeCompare(a.lastRecruiterMessageAt);
	});
}
