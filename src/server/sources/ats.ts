/**
 * Greenhouse, Lever and Ashby job boards (research R7), ported from
 * job-hunter's `sources/ats.py`: public no-auth JSON, one GET per board.
 * Pure parsers; the fetch is in handlers.server.ts. Lever's `createdAt` is
 * read as UTC (a legacy defect read it in local time).
 */
import type { AtsType, RemotePolicy } from "../db/schema.server";
import { arr, obj, parseDate, type ScrapedRole, str, toNumber } from "./types";

export function boardUrl(atsType: AtsType, atsId: string): string {
	const id = encodeURIComponent(atsId);
	switch (atsType) {
		case "greenhouse":
			return `https://boards-api.greenhouse.io/v1/boards/${id}/jobs?content=true`;
		case "lever":
			return `https://api.lever.co/v0/postings/${id}?mode=json`;
		case "ashby":
			return `https://api.ashbyhq.com/posting-api/job-board/${id}?includeCompensation=true`;
	}
}

/** "remote" or "hybrid" when the location says so. */
export function remotePolicyOf(location: string | null): RemotePolicy | null {
	if (!location) return null;
	const lo = location.toLowerCase();
	if (lo.includes("remote")) return "remote";
	if (lo.includes("hybrid")) return "hybrid";
	return null;
}

function idOf(value: unknown): string | null {
	if (typeof value === "string" && value !== "") return value;
	if (typeof value === "number") return String(value);
	return null;
}

function role(
	fields: Omit<ScrapedRole, "payMin" | "payMax" | "payCurrency"> &
		Partial<Pick<ScrapedRole, "payMin" | "payMax" | "payCurrency">>,
): ScrapedRole {
	return { payMin: null, payMax: null, payCurrency: null, ...fields };
}

export function parseGreenhouse(
	companyName: string,
	payload: unknown,
): ScrapedRole[] {
	const out: ScrapedRole[] = [];
	for (const raw of arr(obj(payload).jobs)) {
		const job = obj(raw);
		const externalId = idOf(job.id);
		const applyUrl = str(job.absolute_url);
		if (!externalId || !applyUrl) continue;
		const location = str(obj(job.location).name);
		out.push(
			role({
				externalId,
				companyName,
				title: str(job.title) ?? "",
				location,
				remotePolicy: remotePolicyOf(location),
				postedAt: parseDate(str(job.first_published) || str(job.updated_at)),
				applyUrl,
				description: str(job.content),
			}),
		);
	}
	return out;
}

export function parseLever(
	companyName: string,
	payload: unknown,
): ScrapedRole[] {
	const out: ScrapedRole[] = [];
	for (const raw of arr(payload)) {
		const job = obj(raw);
		const externalId = idOf(job.id);
		const applyUrl = str(job.hostedUrl);
		if (!externalId || !applyUrl) continue;
		const location = str(obj(job.categories).location);
		const createdAt = toNumber(job.createdAt);
		const salary = obj(job.salaryRange);
		const currency = str(salary.currency);
		out.push(
			role({
				externalId,
				companyName,
				title: str(job.text) ?? "",
				location,
				remotePolicy: remotePolicyOf(location),
				postedAt: createdAt === null ? null : new Date(createdAt),
				applyUrl,
				description: str(job.descriptionPlain) || str(job.description) || null,
				payMin: toNumber(salary.min),
				payMax: toNumber(salary.max),
				payCurrency: currency ? currency.toUpperCase() : null,
			}),
		);
	}
	return out;
}

/** Ashby's summary string, e.g. "$156K – $224.2K" (en dash or hyphen). */
const COMP_STRING =
	/(?<cur>[£$€])\s*(?<min>\d+(?:\.\d+)?)K?\s*[\u2013-]\s*\$?\s*(?<max>\d+(?:\.\d+)?)K?/i;
const SYMBOL_TO_CODE: Readonly<Record<string, string>> = {
	"£": "GBP",
	$: "USD",
	"€": "EUR",
};

/**
 * Salary from `compensation.compensationTiers[].components[]` with
 * `compensationType == "Salary"`, else from `compensationTierSummary`.
 */
export function parseAshbyCompensation(comp: unknown): {
	min: number | null;
	max: number | null;
	currency: string | null;
} {
	const c = obj(comp);
	for (const tier of arr(c.compensationTiers)) {
		for (const rawComponent of arr(obj(tier).components)) {
			const component = obj(rawComponent);
			if (component.compensationType !== "Salary") continue;
			const currency = str(component.currencyCode);
			return {
				min: toNumber(component.minValue),
				max: toNumber(component.maxValue),
				currency: currency ? currency.toUpperCase() : null,
			};
		}
	}
	const summary = str(c.compensationTierSummary);
	if (summary) {
		const match = COMP_STRING.exec(summary);
		const groups = match?.groups;
		if (groups?.min && groups.max && groups.cur) {
			const mul = summary.toLowerCase().includes("k") ? 1000 : 1;
			return {
				min: Number(groups.min) * mul,
				max: Number(groups.max) * mul,
				currency: SYMBOL_TO_CODE[groups.cur] ?? null,
			};
		}
	}
	return { min: null, max: null, currency: null };
}

export function parseAshby(
	companyName: string,
	payload: unknown,
): ScrapedRole[] {
	const out: ScrapedRole[] = [];
	for (const raw of arr(obj(payload).jobs)) {
		const job = obj(raw);
		const externalId = idOf(job.id);
		const applyUrl = str(job.jobUrl) || str(job.applyUrl);
		if (!externalId || !applyUrl) continue;
		const location = str(job.location) || str(job.locationName);
		const pay = parseAshbyCompensation(job.compensation);
		out.push(
			role({
				externalId,
				companyName,
				title: str(job.title) ?? "",
				location,
				remotePolicy:
					remotePolicyOf(location) ?? (job.isRemote === true ? "remote" : null),
				postedAt: parseDate(str(job.publishedAt) || str(job.updatedAt)),
				applyUrl,
				description:
					str(job.descriptionPlain) || str(job.descriptionHtml) || null,
				payMin: pay.min,
				payMax: pay.max,
				payCurrency: pay.currency,
			}),
		);
	}
	return out;
}

export function parseBoard(
	atsType: AtsType,
	companyName: string,
	payload: unknown,
): ScrapedRole[] {
	switch (atsType) {
		case "greenhouse":
			return parseGreenhouse(companyName, payload);
		case "lever":
			return parseLever(companyName, payload);
		case "ashby":
			return parseAshby(companyName, payload);
	}
}
