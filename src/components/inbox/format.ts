/**
 * Small words and numbers the Inbox shows: a Recruiter Thread's age, its
 * state as the Tide mock names it, its Fit, when an Auto Probe sends, and
 * the one-line Comp summary. Pure.
 */
import { levelName } from "#/lib/levels";
import { formatRange, payHeadline, type StatedPay } from "#/lib/pay";
import { formatLocalTime, localDay } from "#/lib/send-window";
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

const KIND_NAMES: Record<InboxDraft["kind"], string> = {
	probe: "Probe Reply",
	follow_up: "Follow-up Reply",
	decline: "Decline",
};

export function draftKindName(kind: InboxDraft["kind"]): string {
	return KIND_NAMES[kind];
}

const FIT_NAMES: Record<NonNullable<InboxThread["fit"]>, string> = {
	fit: "Fit",
	maybe: "Maybe",
	not_fit: "Not a fit",
};

export function fitName(fit: NonNullable<InboxThread["fit"]>): string {
	return FIT_NAMES[fit];
}

/**
 * "Sends at 11:12" in the User's time zone, with the weekday when it is not
 * today there ("Sends at 08:00 Mon").
 */
export function sendsAtLabel(
	iso: string,
	timeZone: string,
	now = new Date(),
): string {
	const at = new Date(iso);
	const time = `Sends at ${formatLocalTime(at, timeZone)}`;
	if (localDay(at, timeZone) === localDay(now, timeZone)) return time;
	const weekday = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
	}).format(at);
	return `${time} ${weekday}`;
}

export function stateLabel(
	thread: Pick<InboxThread, "state" | "draft">,
	timeZone: string,
	now = new Date(),
): string {
	const { draft } = thread;
	if (draft?.state === "failed") return "Send failed";
	if (draft?.state === "sending") return "Sending";
	if (draft?.state === "waiting" && draft.autoSendAt)
		return sendsAtLabel(draft.autoSendAt, timeZone, now);
	if (draft?.state === "waiting")
		return draft.kind === "probe"
			? "Draft waiting"
			: draft.kind === "decline"
				? "Decline waiting"
				: "Follow-up waiting";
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
