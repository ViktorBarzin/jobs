/**
 * Draft text made in code: the Probe Reply from the User's template and
 * Probe Topics (no LLM call, `draft.probe-topics`, `draft.topics-placeholder`),
 * the Follow-up variant chosen by the Follow-up order (`draft.followup-order`),
 * whether a Follow-up also chases unanswered Probe Topics
 * (`draft.chase-topics`), the fixed text a variant falls back to, and the
 * Draft checklist the Inbox shows. Pure.
 */

import { hasAmount, type PayRange, type StatedPay } from "#/lib/pay";
import {
	DEFAULT_PROBE_TEMPLATE,
	PROBE_PLACEHOLDERS,
} from "#/lib/probe-template";
import { type ProbeTopics, probeTopicBullets } from "#/lib/probe-topics";
import type { DraftKind, FollowUpVariant } from "../db/schema.server";
import type { GuardResult } from "./guard";

export interface ReplyNames {
	recruiterFirstName: string | null;
	company: string | null;
	roleTitle: string | null;
	userFirstName: string | null;
}

/** "Priya Shah" is "Priya"; an address or nothing is null. */
export function firstName(full: string | null | undefined): string | null {
	const raw = full?.trim().split(/\s+/)[0] ?? "";
	if (raw.includes("@")) return null;
	const word = raw.replace(/[^\p{L}'-]/gu, "");
	if (!word) return null;
	return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Collapses the blank space a missing name leaves at the end ("Kind regards,\n"). */
function tidy(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

type Placeholder = keyof typeof PROBE_PLACEHOLDERS | "topics";

/**
 * The template with `{recruiter_first_name}`, `{company}`, `{role_title}`
 * and `{user_first_name}` filled, and `{topics}` as one bullet per Probe
 * Topic (`draft.topics-placeholder`).
 */
export function fillProbe(
	template: string,
	names: ReplyNames,
	topics: ProbeTopics,
): string {
	const values: Record<Placeholder, string> = {
		recruiter_first_name:
			names.recruiterFirstName ?? PROBE_PLACEHOLDERS.recruiter_first_name,
		company: names.company ?? PROBE_PLACEHOLDERS.company,
		role_title: names.roleTitle ?? PROBE_PLACEHOLDERS.role_title,
		user_first_name: names.userFirstName ?? PROBE_PLACEHOLDERS.user_first_name,
		topics: probeTopicBullets(topics),
	};
	const filled = template.replace(
		/\{(recruiter_first_name|company|role_title|user_first_name|topics)\}/g,
		(_, key: Placeholder) => values[key],
	);
	return tidy(filled);
}

/** The longest name an Auto Probe fills in; a longer one is more likely a sentence than a name. */
export const AUTO_PROBE_NAME_MAX = 80;

/**
 * Whether the names a Probe Reply fills in look like names: each at most
 * AUTO_PROBE_NAME_MAX characters, on one line, with no URL, domain or `@`.
 * The names come from the extract answer about an unauthenticated mail, so
 * a Probe Reply with any other name waits for Approval (`autoprobe.eligible`).
 */
export function namesSafeToAutoSend(names: ReplyNames): boolean {
	return [
		names.recruiterFirstName,
		names.company,
		names.roleTitle,
		names.userFirstName,
	].every(
		(name) =>
			name === null ||
			(name.length <= AUTO_PROBE_NAME_MAX &&
				!/[\r\n@]/.test(name) &&
				!/[a-z][a-z0-9+.-]*:\/\/|www\.|[\p{L}\d-]\.[a-z]{2,}\b/iu.test(name)),
	);
}

/**
 * What a Probe Reply falls back to when the User's own fails the guard: the
 * default template with the User's Probe Topics (`draft.probe-topics`). The
 * labels hold no number, and every save that can change an own line, the
 * pay or the Floor refuses an own line with any money amount.
 */
export function defaultProbe(names: ReplyNames, topics: ProbeTopics): string {
	return fillProbe(DEFAULT_PROBE_TEMPLATE, names, topics);
}

function rangeTop(range: PayRange | null): number | null {
	if (!range) return null;
	return range.max ?? range.min;
}

/**
 * contracts/jobs.md step 1: the stated total's max (else min), else the sum
 * of the stated max (else min) of base, bonus and equity. A total wins over
 * parts stated next to it, since part ranges' maxes are often not paid
 * together. In the stated currency; null when nothing is stated.
 */
export function payTop(pay: StatedPay | null): number | null {
	if (!pay) return null;
	const total = rangeTop(pay.total);
	if (total !== null) return total;
	const parts = [pay.base, pay.bonus, pay.equity]
		.map(rangeTop)
		.filter((v): v is number => v !== null);
	return parts.length === 0 ? null : parts.reduce((a, b) => a + b, 0);
}

function stated(range: PayRange | null): boolean {
	return range !== null && (range.min !== null || range.max !== null);
}

/** No total, and the bonus or the equity is not stated. */
export function packageIncomplete(pay: StatedPay | null): boolean {
	if (!pay || stated(pay.total)) return false;
	return !stated(pay.bonus) || !stated(pay.equity);
}

export interface FollowUpOrderInput {
	/** What the recruiter stated on the thread so far. */
	pay: StatedPay | null;
	/** `payTop(pay)` in GBP; null when nothing is stated or it could not be converted. */
	topGbp: number | null;
	floorGbp: number | null;
	/** The variants of the Follow-ups sent on the thread before. */
	sentBefore: readonly FollowUpVariant[];
}

/**
 * contracts/jobs.md "Follow-up order" (`draft.followup-order`), the first
 * that applies: no amount is `ask_band`; a bonus or equity part missing with
 * no total, and no full-package ask sent before, is `ask_package`; under the
 * Floor with no flexibility ask sent before is `ask_flex`; under the Floor
 * again is `decline`; else `call`. No Floor, or a top that could not be
 * converted to GBP, is never under it. Missing parts are judged before the
 * Floor, so a low base with equity unstated is not called under it; after
 * the one package ask the Floor judges what is stated.
 */
export function chooseVariant(input: FollowUpOrderInput): FollowUpVariant {
	const { pay, topGbp, floorGbp, sentBefore } = input;
	if (!hasAmount(pay)) return "ask_band";
	if (packageIncomplete(pay) && !sentBefore.includes("ask_package"))
		return "ask_package";
	if (floorGbp !== null && topGbp !== null && topGbp < floorGbp)
		return sentBefore.includes("ask_flex") ? "decline" : "ask_flex";
	return "call";
}

/**
 * `draft.chase-topics`: a full-package ask or a call request also asks about
 * the Probe Topics the recruiter has not answered, unless a package ask or a
 * call request was sent on the thread before. Never the others.
 */
export function chasesTopics(
	variant: FollowUpVariant,
	sentBefore: readonly FollowUpVariant[],
): boolean {
	const chasers: readonly FollowUpVariant[] = ["ask_package", "call"];
	return (
		chasers.includes(variant) && !sentBefore.some((v) => chasers.includes(v))
	);
}

/**
 * The text a Follow-up Reply falls back to when the model's fails the guard
 * twice, in the house style (`draft.formal-style`): no number, no chase,
 * since only the model reads which topics are unanswered.
 */
export function fixedFollowUp(
	variant: FollowUpVariant,
	names: ReplyNames,
): string {
	const hi = `Hi ${names.recruiterFirstName ?? PROBE_PLACEHOLDERS.recruiter_first_name},`;
	const body: Record<FollowUpVariant, string> = {
		ask_band:
			"Thank you for your reply. Before we go further, could you share the pay band budgeted for the level, with base, bonus and equity? That would help us both see whether this is a good match.",
		ask_package:
			"Thank you for the details. Could you share the full package for the level in writing, with base, bonus and equity, so I can see the whole picture?",
		ask_flex:
			"Thank you for sharing the package. As it stands, it is below what would make a move work for me. Is there room in the package, or could the role be considered at a more senior level?",
		decline:
			"Thank you for the details. This role is not the right match for me at this point, so I will step back from it. Please do keep me in mind if anything changes or another role comes up.",
		call: "Thank you for the details. The role sounds interesting and worth a conversation. Could you suggest two or three times that suit you?",
	};
	return tidy(
		`${hi}\n\n${body[variant]}\n\nKind regards,\n${names.userFirstName ?? ""}`,
	);
}

/** The three lines under a Draft; Send waits until all hold. */
export interface DraftCheck {
	id: "no_numbers" | "no_floor" | "asks";
	label: string;
	ok: boolean;
	/** What failed, as written in the Draft. */
	detail: string[];
}

/** Accepting or agreeing (`draft.shows-interest`); saying the role sounds interesting is not. */
const COMMITS =
	/\b(i agree|i accept|count me in|i'?m in\b|i am in\b|happy to proceed|let'?s proceed|i'?ll take it|sounds perfect)/i;
const ASKS_BAND = /\b(band|salary|pay|compensation|package)\b/i;
const ASKS_FLEX = /\b(room|flexib\w*|more senior|senior level)\b/i;
const ASKS_CALL = /\b(call|chat|conversation|times?|meet|speak)\b/i;

/** What a Draft of each variant must ask; a decline asks nothing. */
const ASKS: Record<FollowUpVariant, { label: string; pattern: RegExp | null }> =
	{
		ask_band: { label: "asks for the band", pattern: ASKS_BAND },
		ask_package: { label: "asks for the full package", pattern: ASKS_BAND },
		ask_flex: { label: "asks for room in the package", pattern: ASKS_FLEX },
		decline: { label: "declines politely", pattern: null },
		call: { label: "asks for a call", pattern: ASKS_CALL },
	};

function asksOf(
	kind: DraftKind,
	variant: FollowUpVariant | null,
): { label: string; pattern: RegExp | null } {
	if (kind === "probe") return ASKS.ask_band;
	if (kind === "decline") return ASKS.decline;
	return ASKS[variant ?? "ask_band"];
}

export function draftChecks(
	text: string,
	kind: DraftKind,
	variant: FollowUpVariant | null,
	guard: GuardResult,
): DraftCheck[] {
	const commits = COMMITS.exec(text);
	const asks = asksOf(kind, variant);
	return [
		{
			id: "no_numbers",
			label: "no numbers about you",
			ok:
				Boolean(text.trim()) &&
				guard.unknownMoney.length === 0 &&
				guard.nearCurrentPay.length === 0,
			detail: [...guard.unknownMoney, ...guard.nearCurrentPay],
		},
		{
			id: "no_floor",
			label: "Floor not stated",
			ok: guard.nearFloor.length === 0 && !guard.floorWord,
			detail: [...guard.nearFloor, ...(guard.floorWord ? ["Floor"] : [])],
		},
		{
			id: "asks",
			label: `${asks.label}, commits to nothing`,
			ok: (asks.pattern?.test(text) ?? true) && commits === null,
			detail: commits ? [commits[0]] : [],
		},
	];
}

/** The new Message-ID: a random local part at the mailbox's own domain. */
export function newMessageId(mailboxAddress: string): string {
	const domain = mailboxAddress.split("@")[1] ?? "jobs.invalid";
	return `${crypto.randomUUID()}@${domain}`;
}
