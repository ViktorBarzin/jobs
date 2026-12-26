/**
 * `jobs.add-company`: a company job board address as `ats_type` and
 * `ats_id` (data-model.md, companies). Any other address is refused with
 * the list of supported boards.
 */
import type { AtsType } from "../db/schema.server";

const HOSTS: ReadonlyArray<readonly [host: string, atsType: AtsType]> = [
	["boards.greenhouse.io", "greenhouse"],
	["job-boards.greenhouse.io", "greenhouse"],
	["jobs.lever.co", "lever"],
	["jobs.ashbyhq.com", "ashby"],
];

/** The addresses Add company takes, as the refusal lists them. */
export const SUPPORTED_BOARDS: readonly string[] = HOSTS.map(
	([host]) => `https://${host}/<company>`,
);

export interface BoardRef {
	atsType: AtsType;
	atsId: string;
}

/** The board an address names, or null when it is not a supported board. */
export function parseBoardUrl(input: string): BoardRef | null {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	const host = url.hostname.toLowerCase();
	const match = HOSTS.find(([h]) => h === host);
	if (!match) return null;
	const [first] = url.pathname.split("/").filter(Boolean);
	if (!first || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(first)) return null;
	return { atsType: match[1], atsId: first };
}

/** "jane-street" is "Jane Street"; the name a new company gets from its board id. */
export function nameFromBoardId(atsId: string): string {
	return atsId
		.split(/[-_.]+/)
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}
