/**
 * The Robert Walters and Hays UK salary surveys (research R7), ported from
 * job-hunter's `sources/comp/uk_surveys.py`. Legacy read tables with
 * pdfplumber; here `unpdf` gives text items with coordinates, rows are the
 * items grouped by rounded `y`, cells are placed under the header's columns
 * by `x`, and then the legacy table rules apply: a header names the role,
 * seniority, location and 25/50/75% columns, and each row fans out into up
 * to three Comp Points of base pay in GBP under "Industry Benchmark".
 */
import { mapLevel } from "#/lib/levels";
import type { ScrapedCompPoint } from "./types";

export const BENCHMARK_NAME = "Industry Benchmark";

export const SURVEYS = [
	{
		slug: "uk_robert_walters",
		url: "https://www.robertwalters.co.uk/content/dam/robert-walters/country/united-kingdom/files/salary-survey/salary-survey-2026-uk.pdf",
	},
	{
		slug: "uk_hays",
		url: "https://www.hays.co.uk/documents/34684/468706/Hays-UK-Salary-Guide-2026-Digital.pdf",
	},
] as const;

export type SurveySlug = (typeof SURVEYS)[number]["slug"];

export interface SurveyRow {
	role: string;
	seniority: string | null;
	location: string;
	p25: number | null;
	p50: number | null;
	p75: number | null;
}

export type Table = (string | null)[][];

const NUM = /([£]?\s?[\d,]+)/;

/** "£120,000" as 120000; null when the cell has no number. */
export function parseAmount(raw: string): number | null {
	if (!raw) return null;
	const match = NUM.exec(raw);
	if (!match?.[1]) return null;
	const cleaned = match[1].replace(/£/g, "").replace(/,/g, "").trim();
	if (!/^\d+$/.test(cleaned)) return null;
	return Number(cleaned);
}

function clean(cell: string | null | undefined): string {
	if (!cell) return "";
	return cell.replace(/\s+/g, " ").trim();
}

function at(row: (string | null)[], col: number | null): string {
	if (col === null || col >= row.length) return "";
	return row[col] ?? "";
}

function findCol(header: string[], needles: readonly string[]): number | null {
	for (const [i, cell] of header.entries()) {
		const lo = cell.toLowerCase();
		if (needles.some((n) => lo.includes(n))) return i;
	}
	return null;
}

const ROLE = ["role", "function", "position"] as const;
const SENIORITY = ["seniority", "level"] as const;
const LOCATION = ["location", "region"] as const;
const P25 = ["25%", "low", "floor"] as const;
const P50 = ["50%", "median", "mid"] as const;
const P75 = ["75%", "high", "stretch"] as const;

/** Legacy `_rows_from_tables`: | Role | Seniority | Location | 25% | 50% | 75% |. */
export function rowsFromTables(tables: readonly Table[]): SurveyRow[] {
	const out: SurveyRow[] = [];
	for (const table of tables) {
		const [first, ...body] = table;
		if (!first) continue;
		const header = first.map(clean);
		const colRole = findCol(header, ROLE);
		const colSen = findCol(header, SENIORITY);
		const colLoc = findCol(header, LOCATION);
		const colP25 = findCol(header, P25);
		const colP50 = findCol(header, P50);
		const colP75 = findCol(header, P75);
		if (colRole === null || colP50 === null) continue;
		for (const raw of body) {
			if (raw.length === 0 || raw.every((c) => !clean(c))) continue;
			const role = clean(at(raw, colRole));
			if (!role) continue;
			out.push({
				role,
				seniority: clean(at(raw, colSen)) || null,
				location: clean(at(raw, colLoc)) || "london",
				p25: parseAmount(clean(at(raw, colP25))),
				p50: parseAmount(clean(at(raw, colP50))),
				p75: parseAmount(clean(at(raw, colP75))),
			});
		}
	}
	return out;
}

/** London, else UK-wide as `remote_uk`, else the first place as a slug. */
export function bucketFor(location: string): string {
	const lo = location.toLowerCase().trim();
	if (lo.includes("london")) return "london";
	if (lo.includes("uk") || lo.includes("national") || !lo) return "remote_uk";
	const head = (lo.split(/[,/]/, 1)[0] ?? "").trim();
	return (
		head.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "remote_uk"
	);
}

export function rowsToCompPoints(
	rows: readonly SurveyRow[],
): ScrapedCompPoint[] {
	const out: ScrapedCompPoint[] = [];
	for (const row of rows) {
		const bucket = bucketFor(row.location);
		const level = mapLevel(
			row.seniority ? `${row.seniority} ${row.role}` : row.role,
		).slug;
		for (const [label, value] of [
			["p25", row.p25],
			["p50", row.p50],
			["p75", row.p75],
		] as const) {
			if (value === null) continue;
			out.push({
				externalKey:
					`${row.role}|${row.seniority ?? ""}|${bucket}|${label}`.slice(0, 300),
				companyName: BENCHMARK_NAME,
				level,
				locationBucket: bucket,
				currency: "GBP",
				base: { min: value, max: value },
				total: null,
			});
		}
	}
	return out;
}

/** A text item as unpdf's `extractTextItems` gives it (PDF space, origin bottom-left). */
export interface TextItem {
	str: string;
	x: number;
	y: number;
}

/**
 * One page's items as a table: rows by rounded `y` (top first), starting at
 * the first row that reads as a header (a role column and a 50% column).
 * Each later item goes under the header column whose start is the nearest
 * at or left of it, so a wrapped or multi-word cell stays in its column.
 */
export function tableFromItems(items: readonly TextItem[]): Table | null {
	const byY = new Map<number, TextItem[]>();
	for (const item of items) {
		if (!item.str.trim()) continue;
		const key = Math.round(item.y);
		const row = byY.get(key) ?? [];
		row.push(item);
		byY.set(key, row);
	}
	const rows = [...byY.entries()]
		.sort((a, b) => b[0] - a[0])
		.map(([, row]) => row.sort((a, b) => a.x - b.x));
	const headerIndex = rows.findIndex((row) => {
		const cells = row.map((i) => clean(i.str));
		return findCol(cells, ROLE) !== null && findCol(cells, P50) !== null;
	});
	if (headerIndex === -1) return null;
	const header = rows[headerIndex] ?? [];
	const starts = header.map((i) => i.x);
	const table: Table = [header.map((i) => clean(i.str))];
	for (const row of rows.slice(headerIndex + 1)) {
		const cells: (string | null)[] = header.map(() => null);
		for (const item of row) {
			let col = 0;
			for (const [i, start] of starts.entries())
				if (item.x >= start - 2) col = i;
			cells[col] = cells[col] ? `${cells[col]} ${item.str}` : item.str;
		}
		table.push(cells);
	}
	return table;
}
