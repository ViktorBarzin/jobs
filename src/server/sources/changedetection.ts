/**
 * changedetection.io notifications (research R7), ported from job-hunter's
 * `sources/changedetection.py`: each added diff line of 6 to 200
 * characters that has a space, is not all capitals and is not repeated
 * reads as a Role title at the watched careers page.
 */
import { createHash } from "node:crypto";

import type { ScrapedRole } from "./types";

const TITLE_LINE = /^\s*([^\n]{6,200})\s*$/gm;

/** Python `str.isupper()`: has a cased letter and no lower-case one. */
function isUpper(text: string): boolean {
	return text !== text.toLowerCase() && text === text.toUpperCase();
}

export function extractTitlesFromDiff(diffAdded: string): string[] {
	const titles: string[] = [];
	const seen = new Set<string>();
	for (const match of (diffAdded ?? "").matchAll(TITLE_LINE)) {
		const raw = (match[1] ?? "").trim();
		if (isUpper(raw) || !raw.includes(" ")) continue;
		if (seen.has(raw)) continue;
		seen.add(raw);
		titles.push(raw);
	}
	return titles;
}

/** The watched site's name from its host: careers.anthropic.com is "anthropic". */
export function slugFromHost(url: string): string {
	let host = "";
	try {
		host = new URL(url).hostname;
	} catch {
		return "unknown";
	}
	const parts = host
		.replace("careers.", "")
		.replace("jobs.", "")
		.replace("www.", "")
		.split(".")
		.filter(Boolean);
	const first = parts[0];
	if (!first) return "unknown";
	return first
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

export interface CdioNotification {
	watch: string;
	url: string;
	title: string | null;
	diffAdded: string;
}

/**
 * Roles from one notification. The company is the watch title, else the
 * host; `externalId` is sha256("watch:title"), so a repeated line updates
 * the same Role.
 */
export function diffToRoles(n: CdioNotification): ScrapedRole[] {
	const titles = extractTitlesFromDiff(n.diffAdded);
	if (titles.length === 0) return [];
	const company = (n.title ?? slugFromHost(n.url)).trim() || "Unknown";
	return titles.map((title) => ({
		externalId: createHash("sha256")
			.update(`${n.watch}:${title}`, "utf8")
			.digest("hex")
			.slice(0, 16),
		companyName: company.slice(0, 200),
		title: title.slice(0, 250),
		location: null,
		remotePolicy: null,
		postedAt: null,
		applyUrl: n.url,
		description: null,
		payMin: null,
		payMax: null,
		payCurrency: null,
	}));
}
