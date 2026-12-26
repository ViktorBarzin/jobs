/**
 * The Company Research prompt (contracts/llm.md, "Company Research"): one
 * `complete()` with the company, the thread's role and level, the Market
 * Buckets Jobs shows for that company and its count of open Roles. Nothing
 * about the User goes in: no Floor, no current pay (`profile.floor-private`).
 */
import { levelName } from "#/lib/levels";
import type { MarketBucketView, MoneyStats } from "#/lib/market";
import { formatMoney } from "#/lib/pay";

export const RESEARCH_MAX_TOKENS = 1500;

/** The line every report ends with: no tools, so no web search (research R5). */
export const NO_WEB_SEARCH_LINE =
	"This report comes from the model's general knowledge and Jobs's own data. No web search was made.";

export const RESEARCH_SYSTEM = [
	"You write a short Company Research report for a software engineer whom a recruiter contacted about a role.",
	"Write Markdown with exactly two second-level headings, in this order: '## Pay bands' and '## Red flags'.",
	"Under 'Pay bands', give what you know of the company's pay for the role and level, in GBP where you can, and say how sure you are. Use the market figures given when there are any; say when there are none.",
	"Under 'Red flags', list what an engineer should check before going further: layoffs, funding, attrition, on-call load, litigation, or anything else you know. Say 'None known' when you know of none.",
	"You have no web access and no tools. Do not invent sources, links or exact dates. Keep it under 350 words.",
	"Do not add a closing note about your sources; Jobs adds it.",
].join("\n");

export interface ResearchInput {
	company: string;
	role: string | null;
	/** A level slug, or null when unknown. */
	level: string | null;
	buckets: MarketBucketView[];
	openRoles: number;
}

function stats(label: string, value: MoneyStats | null): string | null {
	if (!value) return null;
	return `${label} median ${formatMoney(value.median)} (${formatMoney(value.min)} to ${formatMoney(value.max)})`;
}

function bucketLine(bucket: MarketBucketView): string {
	const parts = [
		stats("total", bucket.total),
		stats("base", bucket.base),
		stats("bonus", bucket.bonus),
		stats("equity", bucket.equity),
	].filter((part): part is string => part !== null);
	const level = bucket.level ? levelName(bucket.level) : "level unknown";
	return `- ${level}, ${bucket.location}, ${bucket.points} Comp Points: ${parts.join("; ") || "no figures"}`;
}

/** The user message: the inputs as plain lines. */
export function researchUserMessage(input: ResearchInput): string {
	const lines = [
		`Company: ${input.company}`,
		`Role: ${input.role ?? "not stated"}`,
		`Level: ${input.level ? levelName(input.level) : "not stated"}`,
		`Open Roles Jobs lists for this company: ${input.openRoles}`,
		"Market figures Jobs has for this company (yearly, GBP):",
		...(input.buckets.length > 0
			? input.buckets.map(bucketLine)
			: ["- none yet"]),
	];
	return lines.join("\n");
}

/** The model's Markdown with the no-web-search line appended once. */
export function finishReport(markdown: string): string {
	const body = markdown.trim();
	return body.includes(NO_WEB_SEARCH_LINE)
		? body
		: `${body}\n\n_${NO_WEB_SEARCH_LINE}_`;
}
