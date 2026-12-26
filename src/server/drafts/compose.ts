/**
 * Draft text made in code: the Probe Reply from the User's template (no LLM
 * call, `draft.probe-content`), the Follow-up variant chosen from the Floor
 * (`draft.followup-by-floor`), the fixed text a variant falls back to, and
 * the Draft checklist the Inbox shows. Pure.
 */

import type { PayRange, StatedPay } from "#/lib/pay";
import {
	DEFAULT_PROBE_TEMPLATE,
	PROBE_PLACEHOLDERS,
} from "#/lib/probe-template";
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

/** Collapses the blank space a missing name leaves at the end ("Thanks,\n"). */
function tidy(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** The template with `{recruiter_first_name}`, `{company}`, `{role_title}` and `{user_first_name}` filled. */
export function fillProbe(template: string, names: ReplyNames): string {
	const values: Record<keyof typeof PROBE_PLACEHOLDERS, string> = {
		recruiter_first_name:
			names.recruiterFirstName ?? PROBE_PLACEHOLDERS.recruiter_first_name,
		company: names.company ?? PROBE_PLACEHOLDERS.company,
		role_title: names.roleTitle ?? PROBE_PLACEHOLDERS.role_title,
		user_first_name: names.userFirstName ?? PROBE_PLACEHOLDERS.user_first_name,
	};
	const filled = template.replace(
		/\{(recruiter_first_name|company|role_title|user_first_name)\}/g,
		(_, key: keyof typeof PROBE_PLACEHOLDERS) => values[key],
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

/** The default template, filled: what a Probe Reply falls back to when the User's own fails the guard. */
export function defaultProbe(names: ReplyNames): string {
	return fillProbe(DEFAULT_PROBE_TEMPLATE, names);
}

function rangeTop(range: PayRange | null): number | null {
	if (!range) return null;
	return range.max ?? range.min;
}

/**
 * contracts/jobs.md step 2: the stated total's max (else min); with no
 * total, the sum of the stated max (else min) of base, bonus and equity.
 * In the stated currency; null when nothing is stated.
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

/**
 * contracts/jobs.md "Follow-up variant": no amount is `ask_band`; no Floor,
 * or a top that could not be converted to GBP, is `call`; under the Floor
 * is `decline`; otherwise `call`.
 */
export function chooseVariant(
	topGbp: number | null,
	hasAmount: boolean,
	floorGbp: number | null,
): FollowUpVariant {
	if (!hasAmount) return "ask_band";
	if (floorGbp === null || topGbp === null) return "call";
	return topGbp < floorGbp ? "decline" : "call";
}

/** The text a Follow-up Reply falls back to when the model's fails the guard twice. */
export function fixedFollowUp(
	variant: FollowUpVariant,
	names: ReplyNames,
): string {
	const hi = `Hi ${names.recruiterFirstName ?? PROBE_PLACEHOLDERS.recruiter_first_name},`;
	const body: Record<FollowUpVariant, string> = {
		decline:
			"Thanks for the details. This one is not a fit for me at this point, so I will pass. Feel free to get in touch again if something changes later.",
		call: "Thanks for putting the details in writing. This looks worth a conversation. Could you suggest two or three times that suit you?",
		ask_band:
			"Before going further I need the pay band in writing: base, bonus and equity at the level you have in mind. Could you send it over?",
	};
	return tidy(`${hi}\n\n${body[variant]}\n\n${names.userFirstName ?? ""}`);
}

/** The three lines under a Draft; Send waits until all hold. */
export interface DraftCheck {
	id: "no_numbers" | "no_floor" | "asks";
	label: string;
	ok: boolean;
	/** What failed, as written in the Draft. */
	detail: string[];
}

const COMMITS =
	/\b(i agree|i accept|count me in|i'?m in\b|i am in\b|happy to proceed|let'?s proceed|i'?ll take it|sounds perfect|yes,? i(?:'m| am) interested)/i;
const ASKS_BAND = /\b(band|salary|pay|compensation|package)\b/i;
const ASKS_CALL = /\b(call|chat|conversation|times?|meet|speak)\b/i;

function asksLabel(kind: DraftKind, variant: FollowUpVariant | null): string {
	if (kind === "follow_up" && variant === "call")
		return "asks for a call, commits to nothing";
	if (kind === "decline" || (kind === "follow_up" && variant === "decline"))
		return "declines politely, commits to nothing";
	return "asks for the band, commits to nothing";
}

export function draftChecks(
	text: string,
	kind: DraftKind,
	variant: FollowUpVariant | null,
	guard: GuardResult,
): DraftCheck[] {
	const commits = COMMITS.exec(text);
	let asks = true;
	if (kind === "probe" || variant === "ask_band") asks = ASKS_BAND.test(text);
	else if (variant === "call") asks = ASKS_CALL.test(text);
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
			label: asksLabel(kind, variant),
			ok: asks && commits === null,
			detail: commits ? [commits[0]] : [],
		},
	];
}

/** The new Message-ID: a random local part at the mailbox's own domain. */
export function newMessageId(mailboxAddress: string): string {
	const domain = mailboxAddress.split("@")[1] ?? "jobs.invalid";
	return `${crypto.randomUUID()}@${domain}`;
}
