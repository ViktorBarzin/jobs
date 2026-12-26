/**
 * LinkedIn's guest job search (research R7): the unauthenticated
 * `seeMoreJobPostings` page, one page of about 10 cards per search term.
 * Legacy job-hunter reached it through python-jobspy; this parses the cards
 * with cheerio. Weekly, 4 terms, first page only, a browser User-Agent.
 */
import { load } from "cheerio";

import { parseDate, type ScrapedRole } from "./types";

export const LINKEDIN_SEARCH_TERMS = [
	"software engineer",
	"site reliability engineer",
	"platform engineer",
	"staff software engineer",
] as const;

export const LINKEDIN_LOCATION = "London, United Kingdom";

/** A desktop browser's User-Agent: the guest endpoint answers bots differently. */
export const BROWSER_USER_AGENT =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function linkedinSearchUrl(term: string): string {
	const query = new URLSearchParams({
		keywords: term,
		location: LINKEDIN_LOCATION,
		distance: "50",
		f_TPR: "r604800",
		start: "0",
	});
	return `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${query.toString()}`;
}

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
	"£": "GBP",
	$: "USD",
	"€": "EUR",
};

/** "£80,000.00 - £100,000.00" (yearly); null for hourly or monthly pay. */
export function parseLinkedinSalary(
	text: string,
): { min: number | null; max: number | null; currency: string | null } | null {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean || /\/\s*(hr|hour|mo|month|day|wk|week)\b/i.test(clean))
		return null;
	const amounts = [...clean.matchAll(/([£$€])\s?([\d,]+(?:\.\d+)?)\s?(k)?/gi)];
	if (amounts.length === 0) return null;
	const values = amounts.map((m) => {
		const n = Number((m[2] ?? "").replace(/,/g, ""));
		return m[3] ? n * 1000 : n;
	});
	const symbol = amounts[0]?.[1] ?? "";
	return {
		min: values[0] ?? null,
		max: values[1] ?? values[0] ?? null,
		currency: CURRENCY_SYMBOLS[symbol] ?? null,
	};
}

/** The job id: the last `-` segment of the link's path. */
function jobIdOf(href: string): string | null {
	let path: string;
	try {
		path = new URL(href).pathname;
	} catch {
		return null;
	}
	const last = path.replace(/\/+$/, "").split("/").pop() ?? "";
	const id = last.split("-").pop() ?? "";
	return /^\d+$/.test(id) ? id : null;
}

function text(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

export function parseLinkedinCards(html: string): ScrapedRole[] {
	const $ = load(html);
	const out: ScrapedRole[] = [];
	$("div.base-search-card").each((_, el) => {
		const card = $(el);
		const href = card.find("a.base-card__full-link").attr("href");
		if (!href) return;
		const externalId = jobIdOf(href);
		if (!externalId) return;
		const url = new URL(href);
		url.search = "";
		const title = text(card.find("h3.base-search-card__title").text());
		const subtitle = card.find("h4.base-search-card__subtitle");
		const company =
			text(subtitle.find("a").text()) || text(subtitle.text()) || "unknown";
		const location =
			text(card.find("span.job-search-card__location").text()) || null;
		const posted = card
			.find(
				"time.job-search-card__listdate, time.job-search-card__listdate--new",
			)
			.attr("datetime");
		const salary = parseLinkedinSalary(
			card.find("span.job-search-card__salary-info").text(),
		);
		out.push({
			externalId,
			companyName: company.slice(0, 200),
			title: title.slice(0, 250),
			location,
			remotePolicy: location?.toLowerCase().includes("remote")
				? "remote"
				: null,
			postedAt: parseDate(posted ?? null),
			applyUrl: url.toString(),
			description: null,
			payMin: salary?.min ?? null,
			payMax: salary?.max ?? null,
			payCurrency: salary?.currency ?? null,
		});
	});
	return out;
}
