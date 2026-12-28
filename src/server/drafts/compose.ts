/**
 * Draft text made in code: the filled Probe Reply template, which is the
 * Probe Reply when the model's is refused (`draft.topics-placeholder`,
 * `draft.probe-refusals`), the refusals themselves, the Follow-up variant
 * chosen by the Follow-up order (`draft.followup-order`), whether a
 * Follow-up also chases unanswered Probe Topics (`draft.chase-topics`), the
 * fixed text a variant falls back to, and the Draft checklist the Inbox
 * shows. Pure.
 */

import { hasAmount, type PayRange, type StatedPay } from "#/lib/pay";
import {
	DEFAULT_PROBE_TEMPLATE,
	PROBE_PLACEHOLDERS,
} from "#/lib/probe-template";
import { type ProbeTopics, probeTopicBullets } from "#/lib/probe-topics";
import type { DraftKind, FollowUpVariant } from "../db/schema.server";
import {
	contactProblems,
	type GuardInput,
	type GuardResult,
	guardDraft,
	MAX_PROBE_WORDS,
	styleProblems,
} from "./guard";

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

/**
 * What the filled template falls back to when the User's own fails the
 * guard: the default template with the User's Probe Topics
 * (`draft.probe-refusals`). The labels hold no number, and every save that
 * can change an own line, the pay or the Floor refuses an own line with any
 * money amount.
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

/**
 * Accepting or agreeing (`draft.shows-interest`); saying the role sounds
 * interesting is not. Every Draft kind is held to this.
 */
const ACCEPTS =
	/\b(i agree|i accept|count me in|i'?m in\b|i am in\b|happy to proceed|let'?s proceed|i'?ll take it|sounds perfect)/i;

/**
 * What a model-written Probe Reply may not commit to. Auto Probe sends it
 * unattended, so on top of ACCEPTS this covers consent to be submitted or put
 * forward, agreeing to a slot or time, and agreeing to move forward
 * (`draft.probe-refusals`). Only probeRefusals applies it: the Draft
 * checklist, which also gates a human Send, keeps ACCEPTS alone for every
 * kind, because the User's Send approves what the Draft says. Asking the
 * recruiter to send or share something ("could you send me") is not a
 * commitment.
 */
const COMMITS_PROBE = new RegExp(
	[
		ACCEPTS.source,
		// Agreeing to go on: "happy to proceed", "I would be glad to move forward".
		String.raw`\b(?:glad|happy|keen|eager|willing|ready|delighted|like|love|want|let'?s) (?:to )?(?:proceed|progress|apply|go ahead|move forward|go forward|take (?:this|it|things) forward|be (?:put forward|put up|submitted|considered|presented))\b`,
		String.raw`\b(?:let'?s|we can|i can) (?:move|go) forward\b`,
		// Consent to submit or put forward.
		String.raw`\bgo ahead and\b|\bgo-ahead\b|\b(?:please|you can|you may|feel free to) (?:go ahead|proceed|submit|present|put me|put my)\b`,
		String.raw`\b(?:submit|present|introduce|represent) me\b|\bput (?:me|my name|my cv|my details) (?:forward|up|through)\b`,
		String.raw`\b(?:submit|send|share|forward|pass on|put forward) my (?:cv|resume|résumé|details|profile|application|name)\b`,
		String.raw`\b(?:you have|with) my (?:consent|permission|approval|blessing)\b|\bi (?:consent|authori[sz]e|give (?:my )?(?:consent|permission))\b`,
		// Agreeing to a slot or time.
		String.raw`\b(?:i'?m|i am|i'?ll be|i will be) (?:free|available)\b|\b(?:works|suits) (?:for )?me\b|\bi can do\b`,
		String.raw`\b(?:book|pencil|lock|put) (?:me|it|that|us) in\b|\bsee you (?:on|at|then|tomorrow|next)\b|\bi'?ll (?:join|attend|be there|dial in)\b`,
		String.raw`\b\d{1,2}(?:[:.]\d{2})?\s?(?:am|pm)\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b`,
	].join("|"),
	"i",
);
const ASKS_BAND = /\b(band|salary|pay|compensation|package)\b/i;
const ASKS_FLEX = /\b(room|flexib\w*|more senior|senior level)\b/i;
const ASKS_CALL = /\b(call|chat|conversation|times?|meet|speak)\b/i;
/** A question or a bullet: a Probe Reply asks about what the mail left open (`draft.probe-asks-open`). */
const ASKS_OPEN = /\?|^\s*[-•*]\s+\S/m;

/** What a Draft of each variant must ask; a decline asks nothing. */
const ASKS: Record<FollowUpVariant, { label: string; pattern: RegExp | null }> =
	{
		ask_band: { label: "asks for the band", pattern: ASKS_BAND },
		ask_package: { label: "asks for the full package", pattern: ASKS_BAND },
		ask_flex: { label: "asks for room in the package", pattern: ASKS_FLEX },
		decline: { label: "declines politely", pattern: null },
		call: { label: "asks for a call", pattern: ASKS_CALL },
	};

/**
 * A Probe Reply asks only what the mail left open, so a mail that states the
 * band gets no band ask (`draft.probe-asks-open`): it must ask something.
 */
const ASKS_PROBE = {
	label: "asks what the mail left open",
	pattern: ASKS_OPEN,
};

function asksOf(
	kind: DraftKind,
	variant: FollowUpVariant | null,
): { label: string; pattern: RegExp | null } {
	if (kind === "probe") return ASKS_PROBE;
	if (kind === "decline") return ASKS.decline;
	return ASKS[variant ?? "ask_band"];
}

export function draftChecks(
	text: string,
	kind: DraftKind,
	variant: FollowUpVariant | null,
	guard: GuardResult,
): DraftCheck[] {
	const commits = ACCEPTS.exec(text);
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

/** What a model-written Probe Reply is made from: `ProbePromptInput` holds these. */
export interface ProbeSources {
	userFirstName: string | null;
	template: string;
	/** The Probe Topics, as `probeTopicLines` gives them. */
	topics: readonly string[];
	brief: string | null;
	mail: { fromName: string; subject: string; bodyText: string };
}

/** Lower case, no accents, straight apostrophes, no thousands separators: "Zürich" is "zurich", "150,000" is "150000". */
function normalised(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[‘’]/g, "'")
		.replace(/(\d)[,.](?=\d{3}\b)/g, "$1")
		.toLowerCase();
}

const WORD = /[\p{L}\p{N}]+(?:'\p{L}+)*/gu;

function wordsOf(text: string): string[] {
	return normalised(text).match(WORD) ?? [];
}

/** The values of the figures in a text: "150k" and "150000" are both 150000, "3" is 3. */
function figuresOf(text: string): Set<number> {
	const figures = new Set<number>();
	for (const m of normalised(text).matchAll(
		/(\d+(?:\.\d+)?)(?:\s?(k|m)\b)?/g,
	)) {
		const scale = m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1;
		figures.add(Number(m[1]) * scale);
	}
	return figures;
}

const RUN = 4;

function runsOf(words: readonly string[]): Set<string> {
	const runs = new Set<string>();
	for (let i = 0; i + RUN <= words.length; i++)
		runs.add(words.slice(i, i + RUN).join(" "));
	return runs;
}

/**
 * The Brief's capitalised words that do not start a sentence or a line,
 * normalised: names such as an employer or a city. "I" and "I'm" are not.
 */
function briefNames(brief: string): Set<string> {
	const names = new Set<string>();
	for (const m of brief.matchAll(/[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu)) {
		if (!/^\p{Lu}/u.test(m[0])) continue;
		const before = brief.slice(0, m.index);
		const previous = before.replace(/[\s"'“”‘’([*•-]+$/u, "");
		const startsSentence =
			previous === "" ||
			/[.!?]$/.test(previous) ||
			before.slice(previous.length).includes("\n");
		const word = normalised(m[0]);
		if (startsSentence || word === "i" || word.startsWith("i'")) continue;
		names.add(word);
	}
	return names;
}

/**
 * Whether a Probe Reply copies from the Brief what the recruiter's mail, the
 * template, the Probe Topics and the User's first name do not hold
 * (`draft.probe-refusals`): a figure, a name the Brief capitalises mid-
 * sentence (an employer, a city), or a run of four words. The Brief is free
 * text, so it may hold the employer, notice period, visa status or pay; a
 * text that repeats them is not sent unattended.
 */
function copiesBrief(text: string, sources: ProbeSources): boolean {
	if (!sources.brief) return false;
	const { mail } = sources;
	const allowedTexts = [
		mail.fromName,
		mail.subject,
		mail.bodyText,
		sources.template,
		sources.userFirstName ?? "",
		...sources.topics,
	];
	const allowedWords = new Set(allowedTexts.flatMap(wordsOf));
	const allowedFigures = new Set(
		allowedTexts.flatMap((t) => [...figuresOf(t)]),
	);
	const allowedRuns = new Set(
		allowedTexts.flatMap((t) => [...runsOf(wordsOf(t))]),
	);
	const replyWords = wordsOf(text);
	const briefFigures = figuresOf(sources.brief);
	if (
		[...figuresOf(text)].some(
			(f) => briefFigures.has(f) && !allowedFigures.has(f),
		)
	)
		return true;
	const names = briefNames(sources.brief);
	if (replyWords.some((w) => names.has(w) && !allowedWords.has(w))) return true;
	const briefRuns = runsOf(wordsOf(sources.brief));
	return [...runsOf(replyWords)].some(
		(r) => briefRuns.has(r) && !allowedRuns.has(r),
	);
}

/**
 * The reason a commitment is refused for. It names the forms, so the one
 * regeneration knows what to leave out, and holds no number.
 */
const COMMITS_REASON =
	"it commits to something: it accepts or agrees, agrees to be submitted or put forward, names a day or a time, or says the user is free or available";

/**
 * Why a model-written Probe Reply is refused (`draft.probe-refusals`), empty
 * when it may be the Draft: a link, an email address or a phone number; a
 * number about the User or the word "floor" (the numbers guard); a
 * commitment (COMMITS_PROBE) or no question or bullet; text copied from the
 * Brief (`copiesBrief`); a style problem (`draft.formal-style`, at most
 * MAX_PROBE_WORDS). The reasons go back to the model on the one
 * regeneration, so they name the rule and never quote the number or the
 * copied text (`draft.no-user-numbers`).
 */
export function probeRefusals(
	text: string,
	guard: GuardInput,
	sources: ProbeSources,
): string[] {
	const result = guardDraft(text, guard);
	const reasons = new Set(contactProblems(text).map((p) => `it has ${p}`));
	if (!result.ok) reasons.add("it stated a number");
	else if (result.floorWord) reasons.add('it says "floor"');
	if (COMMITS_PROBE.test(text)) reasons.add(COMMITS_REASON);
	else if (!ASKS_OPEN.test(text)) reasons.add("it asks nothing");
	if (copiesBrief(text, sources)) reasons.add("it repeats the Brief");
	return [...reasons, ...styleProblems(text, MAX_PROBE_WORDS)];
}

/** The new Message-ID: a random local part at the mailbox's own domain. */
export function newMessageId(mailboxAddress: string): string {
	const domain = mailboxAddress.split("@")[1] ?? "jobs.invalid";
	return `${crypto.randomUUID()}@${domain}`;
}
