/**
 * The numbers guard (contracts/llm.md, `draft.no-user-numbers`,
 * `profile.floor-private`): every Draft, generated or edited, is checked
 * before it is stored or approved. Pure, so the Inbox checklist and the
 * approval run the same rules.
 *
 * Refused:
 * - a money amount (£, $, €, a 3-letter currency code, or a number with
 *   `k` or `,000`) that the recruiter's own messages do not state;
 * - any number within 5% of the User's current pay or Floor, in the forms
 *   150000, 150,000, 150k or £150k.
 */
export interface GuardProfile {
	currentPayGbp: number | null;
	floorGbp: number | null;
}

export interface GuardInput {
	/** Every message the recruiter sent in the thread. */
	recruiterText: string;
	profile: GuardProfile;
}

export interface GuardResult {
	ok: boolean;
	/** Money amounts the recruiter never stated, as written in the Draft. */
	unknownMoney: string[];
	/** Numbers within 5% of the User's current pay. */
	nearCurrentPay: string[];
	/** Numbers within 5% of the Floor. */
	nearFloor: string[];
	/** The word "Floor": shown on the checklist, not refused, since "the 5th floor" is fine. */
	floorWord: boolean;
}

const NEAR = 0.05;
const CODES =
	"GBP|USD|EUR|CHF|CAD|AUD|SEK|NOK|DKK|PLN|JPY|SGD|INR|NZD|HKD|CNY|ILS|ZAR";
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const SUFFIX = String.raw`\s?(?:k|K|m|M|mn|bn)?\b`;

/** Money as written: a symbol or code before the number, or a `k` / `,000` number. */
const MONEY = new RegExp(
	[
		String.raw`[£$€]\s?(?:${NUMBER})${SUFFIX}`,
		String.raw`\b(?:${CODES})\s?(?:${NUMBER})${SUFFIX}`,
		String.raw`\b(?:${NUMBER})\s?(?:${CODES})\b`,
		String.raw`\b\d+(?:\.\d+)?\s?[kK]\b`,
		String.raw`\b\d{1,3}(?:,000)+\b`,
	].join("|"),
	"g",
);

/** Any figure that could be pay: 150000, 150,000, 150k, £150k. */
const FIGURE = new RegExp(
	String.raw`(?:[£$€]\s?)?(?:${NUMBER})\s?(?:k|K|m|M)?\b`,
	"g",
);

/** The value a money or figure match stands for: "£150k" is 150000. */
export function amountOf(text: string): number | null {
	const match = /(\d[\d,]*(?:\.\d+)?)\s?(k|m|mn|bn)?\b/i.exec(text);
	if (!match?.[1]) return null;
	const value = Number(match[1].replace(/,/g, ""));
	if (!Number.isFinite(value)) return null;
	const suffix = match[2]?.toLowerCase();
	if (suffix === "k") return value * 1_000;
	if (suffix === "m" || suffix === "mn") return value * 1_000_000;
	if (suffix === "bn") return value * 1_000_000_000;
	return value;
}

function moneyIn(text: string): string[] {
	return [...text.matchAll(MONEY)].map((m) => m[0].trim());
}

/** The money values the recruiter stated, also bare figures such as "300,000". */
function statedValues(recruiterText: string): Set<number> {
	const values = new Set<number>();
	for (const m of recruiterText.matchAll(FIGURE)) {
		const value = amountOf(m[0]);
		if (value !== null) values.add(value);
	}
	return values;
}

function near(value: number, target: number | null): boolean {
	if (target === null || target <= 0) return false;
	return Math.abs(value - target) <= target * NEAR;
}

export function guardDraft(text: string, input: GuardInput): GuardResult {
	const stated = statedValues(input.recruiterText);
	const unknownMoney = moneyIn(text).filter((m) => {
		const value = amountOf(m);
		return value === null || !stated.has(value);
	});
	const nearCurrentPay: string[] = [];
	const nearFloor: string[] = [];
	for (const m of text.matchAll(FIGURE)) {
		const value = amountOf(m[0]);
		// Pay figures only: a year or a count of minutes is not one.
		if (value === null || value < 1_000) continue;
		if (near(value, input.profile.currentPayGbp))
			nearCurrentPay.push(m[0].trim());
		if (near(value, input.profile.floorGbp)) nearFloor.push(m[0].trim());
	}
	return {
		ok:
			unknownMoney.length === 0 &&
			nearCurrentPay.length === 0 &&
			nearFloor.length === 0,
		unknownMoney,
		nearCurrentPay,
		nearFloor,
		floorWord: /\bfloor\b/i.test(text),
	};
}

/**
 * Phrases a generated Draft must not use (contracts/llm.md,
 * `draft.formal-style`): gushing and filler. One plain thank-you, such as
 * "Thank you for getting in touch", is allowed.
 */
export const BANNED_PHRASES = [
	"excited",
	"I would love to",
	"thank you for considering me",
	"I look forward to hearing from you",
] as const;

/** A Follow-up Reply or decline is at most this many words (`draft.formal-style`). */
export const MAX_GENERATED_WORDS = 120;

/**
 * A model-written Probe Reply is at most this many words: one bullet per
 * open Probe Topic (up to 12 ticked and 5 own lines) needs more room than a
 * Follow-up, and a longer one is no longer the template's shape.
 */
export const MAX_PROBE_WORDS = 200;

/**
 * Why a generated Draft is not usable as made: style on top of the numbers
 * guard (`draft.formal-style`): no banned phrase or placeholder, at most
 * `maxWords` (MAX_GENERATED_WORDS for a Follow-up Reply or decline), "Hi" to
 * open, "Kind regards," to close, one thank-you.
 */
export function styleProblems(
	text: string,
	maxWords: number = MAX_GENERATED_WORDS,
): string[] {
	const problems: string[] = [];
	const lower = text.toLowerCase();
	for (const phrase of BANNED_PHRASES)
		if (lower.includes(phrase.toLowerCase())) problems.push(phrase);
	const placeholder = /\[[A-Za-z][A-Za-z ]*\]|\{[a-z_]+\}/.exec(text);
	if (placeholder) problems.push(placeholder[0]);
	const words = text.split(/\s+/).filter(Boolean).length;
	if (words > maxWords) problems.push(`${words} words`);
	if (!text.trim()) return [...problems, "empty"];
	if (!/^Hi\b/.test(text.trim())) problems.push('no "Hi" to open');
	if (!/\nKind regards,(\n|$)/.test(text.trim()))
		problems.push('no "Kind regards," to close');
	const thanks = text.match(/\bthank/gi)?.length ?? 0;
	if (thanks > 1) problems.push(`${thanks} thank-yous`);
	return problems;
}

/**
 * A link: a scheme, `www.`, or a dot between a letter or digit and two
 * letters ("evil.example/verify", "x.io"). It also takes the odd "Node.js";
 * a refused Probe Reply only falls back to the filled template.
 */
const LINK = /[a-z][a-z0-9+.-]*:\/\/|www\.|[\p{L}\d-]\.[a-z]{2,}\b/iu;
const EMAIL = /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/u;
/** A run of digits with spaces, dots, dashes or brackets between them. */
const DIGIT_RUN = /\+?\(?\d[\d \t().-]*\d/g;

/**
 * A phone number: a run of 9 or more digits, or 7 or more after a `+`.
 * Years, ISO dates (8 digits) and pay figures with commas are not one.
 */
function hasPhoneNumber(text: string): boolean {
	return [...text.matchAll(DIGIT_RUN)].some((match) => {
		const digits = match[0].replace(/\D/g, "").length;
		return digits >= 9 || (match[0].startsWith("+") && digits >= 7);
	});
}

/**
 * Contact details a model-written Probe Reply must not hold
 * (`draft.probe-refusals`): a link, an email address, a phone number. The
 * recruiter's mail may ask for any of them; only the User adds them, by
 * editing the Draft.
 */
export function contactProblems(text: string): string[] {
	const withoutEmails = text.replace(new RegExp(EMAIL.source, "gu"), " ");
	return [
		...(LINK.test(withoutEmails) ? ["a link"] : []),
		...(EMAIL.test(text) ? ["an email address"] : []),
		...(hasPhoneNumber(text) ? ["a phone number"] : []),
	];
}
