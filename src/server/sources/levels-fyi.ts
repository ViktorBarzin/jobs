/**
 * levels.fyi per-level pay (research R7), ported from job-hunter's
 * `sources/comp/levels_fyi.py`: the sanctioned `.md` view of a company's
 * salary page for one job family, with its "Levels Breakdown" table of
 * median total pay. One Comp Point per company, family and level.
 *
 * Since 2026-11-15 levels.fyi answers 202 to every request, so a run stops
 * at its first non-200 and the Job Source shows `blocked`.
 * Attribution: "Data source: Levels.fyi (https://www.levels.fyi)".
 */
import { mapLevel } from "#/lib/levels";
import type { ScrapedCompPoint } from "./types";

export const LEVELS_FYI_FAMILIES = [
	["software-engineer", "Software Engineer"],
	["software-engineering-manager", "Software Engineering Manager"],
	["machine-learning-engineer", "Machine Learning Engineer"],
	["site-reliability-engineer", "Site Reliability Engineer"],
	["security-engineer", "Security Engineer"],
	["data-engineer", "Data Engineer"],
] as const;

export type LevelsFyiFamily = (typeof LEVELS_FYI_FAMILIES)[number];

export function levelsFyiUrl(companySlug: string, familySlug: string): string {
	return `https://www.levels.fyi/companies/${encodeURIComponent(companySlug)}/salaries/${familySlug}.md`;
}

const LOCATION = /^\*\*Location:\*\*\s*(.+?)\s*$/m;
const CURRENCY = /^\*\*Currency:\*\*\s*([A-Za-z]{3})/m;
const AGG_MEDIAN = /Median Total Compensation[^:\n]*:\s*(.+)$/m;
const LAST_UPDATED = /Last Updated:\s*(.+?)\s*$/m;

const UK_MARKERS = [
	"london",
	"united kingdom",
	"england",
	"scotland",
	"wales",
	"britain",
	" uk ",
];
const US_MARKERS = ["united states", "usa", " us "];

/** A declared location as a bucket: UK pages roll up to `london`, US to `us`. */
export function bucketForLevelsLocation(declared: string | null): string {
	if (!declared) return "unspecified";
	const padded = ` ${declared.toLowerCase().trim()} `;
	if (UK_MARKERS.some((m) => padded.includes(m))) return "london";
	if (US_MARKERS.some((m) => padded.includes(m))) return "us";
	const head = (declared.trim().split(/[,/]/, 1)[0] ?? "").trim().toLowerCase();
	return (
		head.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unspecified"
	);
}

/** "£44,855" as 44855; null when there are no digits. */
function toAmount(raw: string | undefined): number | null {
	if (!raw) return null;
	const digits = raw.replace(/[^0-9.]/g, "");
	if (!digits || digits === ".") return null;
	const n = Number(digits);
	return Number.isFinite(n) ? n : null;
}

export interface RoleMdDoc {
	declaredLocation: string | null;
	currency: string;
	aggregateMedian: number | null;
	lastUpdated: string | null;
	levels: [label: string, total: number][];
}

function extractLevels(md: string): [string, number][] {
	const out: [string, number][] = [];
	let inBlock = false;
	for (const line of md.split(/\r?\n/)) {
		const stripped = line.trim();
		if (stripped.startsWith("#")) {
			inBlock =
				stripped.replace(/^#+/, "").trim().toLowerCase() === "levels breakdown";
			continue;
		}
		if (!inBlock || stripped === "") continue;
		if (!stripped.startsWith("|")) break;
		const cells = stripped
			.replace(/^\|+|\|+$/g, "")
			.split("|")
			.map((c) => c.trim());
		const [level, value] = cells;
		if (level === undefined || value === undefined) continue;
		if (level.toLowerCase() === "level" || /^[-: ]*$/.test(level)) continue;
		const total = toAmount(value);
		if (total !== null) out.push([level, total]);
	}
	return out;
}

export function parseRoleMdDoc(md: string): RoleMdDoc {
	return {
		declaredLocation: LOCATION.exec(md)?.[1]?.trim() ?? null,
		currency: CURRENCY.exec(md)?.[1]?.toUpperCase() ?? "USD",
		aggregateMedian: toAmount(AGG_MEDIAN.exec(md)?.[1]),
		lastUpdated: LAST_UPDATED.exec(md)?.[1]?.trim() ?? null,
		levels: extractLevels(md),
	};
}

/** One Comp Point per level, keyed `company:family:level` as job-hunter keyed them. */
export function roleMdToCompPoints(
	company: { slug: string; displayName: string },
	doc: RoleMdDoc,
	family: LevelsFyiFamily,
): ScrapedCompPoint[] {
	const [familySlug, familyName] = family;
	const bucket = bucketForLevelsLocation(doc.declaredLocation);
	return doc.levels.map(([label, total]) => ({
		externalKey: `${company.slug}:${familySlug}:${label.toLowerCase()}`,
		companyName: company.displayName,
		level: mapLevel(`${familyName} ${label}`).slug,
		locationBucket: bucket,
		currency: doc.currency,
		base: null,
		total: { min: total, max: total },
	}));
}
