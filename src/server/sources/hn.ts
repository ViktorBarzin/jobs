/**
 * Hacker News "Ask HN: Who is hiring?" through the Algolia API (research
 * R7), ported from job-hunter's `sources/hn.py`. Two GETs: the newest
 * `whoishiring` stories, then the chosen story's comment tree.
 *
 * One fix over the port: Algolia separates paragraphs with `<p>`, not a
 * newline, so the legacy "first line" was the whole comment and the
 * location ran on into the text. Here `<p>` and `<br>` end the line.
 */
import type { RemotePolicy } from "../db/schema.server";
import { arr, obj, parseDate, type ScrapedRole, str } from "./types";

export const HN_SEARCH_URL =
	"https://hn.algolia.com/api/v1/search_by_date?tags=author_whoishiring%2Cstory&query=who+is+hiring&hitsPerPage=5";

export function hnItemUrl(id: string): string {
	return `https://hn.algolia.com/api/v1/items/${encodeURIComponent(id)}`;
}

/** The first hit titled "who is hiring" that is not "wants to be hired". */
export function pickHiringStory(payload: unknown): string | null {
	for (const raw of arr(obj(payload).hits)) {
		const hit = obj(raw);
		const title = (str(hit.title) ?? "").toLowerCase();
		if (
			title.includes("who is hiring") &&
			!title.includes("wants to be hired")
		) {
			const id = hit.objectID;
			if (typeof id === "string" && /^\d+$/.test(id)) return id;
			if (typeof id === "number") return String(id);
		}
	}
	return null;
}

const ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	quot: '"',
	lt: "<",
	gt: ">",
	apos: "'",
	nbsp: " ",
};

function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
		(whole, name: string) => {
			if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? whole;
			const hex = name[1] === "x" || name[1] === "X";
			const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		},
	);
}

/** Comment HTML as text: paragraphs become newlines, tags go, entities are decoded. */
export function stripHtml(html: string): string {
	return decodeEntities(
		html.replace(/<\s*(p|br)\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""),
	).trim();
}

const POLICY = /\b(remote|hybrid|on-?site|in[- ]office|in[- ]person)\b/i;

/** The first policy word in the header line; the body is not read, so an ONSITE post that mentions "remote" stays onsite. */
function remotePolicyOf(header: string): RemotePolicy | null {
	const word = POLICY.exec(header)?.[1]?.toLowerCase();
	if (!word) return null;
	if (word === "remote") return "remote";
	if (word === "hybrid") return "hybrid";
	return "onsite";
}

const EMPLOYMENT =
	/^(full|part)[\s-]?time\b|^(contract|freelance|permanent|commission|interns?\b|internships?\b|w-?2\b)/i;
const LINK = /^(https?:\/\/|www\.)|^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(\/\S*)?$/i;
const MONEY =
	/[$£€¥₹]\s?\d|\d\s?[kKmM]\b|\b(USD|EUR|GBP|CAD|LPA|salary|equity|visa|relocation)\b|\/(hr|hour|month|year)\b/i;
const ROLE =
	/\b(engineers?|engineering|eng|developers?|devs?|programmers?|coders?|managers?|scientists?|designers?|leads?|head|directors?|architects?|analysts?|administrators?|sysadmins?|sre|devops|fde|founding|co-?founder|cto|vp|specialists?|researchers?|research|roles?|positions?|staff|consultants?|support|sales|marketing|recruiters?|writers?|ops|operations|technicians?|testers?|strategists?|evangelists?|setter|closer|reps?)\b/i;

type HeaderPart = "skip" | "policy" | "role" | "place";

/** What one `|` field of the header holds; posts order the fields freely. */
function classify(part: string): HeaderPart {
	if (LINK.test(part) || MONEY.test(part)) return "skip";
	if (ROLE.test(part)) return "role";
	if (EMPLOYMENT.test(part)) return "skip";
	const rest = part
		.replace(new RegExp(POLICY.source, "gi"), "")
		.replace(/\b(or|and)\b|[\s/&+,()-]/gi, "");
	return rest === "" ? "policy" : "place";
}

/**
 * One top-level comment: "Company | ..." on its first line. The other
 * fields come in any order ("Company | Location | Role | Full-time"), so
 * each is classified: the title is the first field that names a role, the
 * location the first that names a place, else a bare policy ("Remote").
 */
export function parseHnComment(comment: unknown): ScrapedRole | null {
	const c = obj(comment);
	const html = str(c.text) ?? "";
	if (!html) return null;
	const text = stripHtml(html);
	const newline = text.indexOf("\n");
	const firstLine = newline === -1 ? text : text.slice(0, newline);
	const parts = firstLine
		.split("|")
		.map((p) => p.trim())
		.filter(Boolean);
	const company = parts[0] ?? firstLine.trim();
	if (!company) return null;
	const rawId = c.id ?? c.objectID;
	const externalId =
		typeof rawId === "number" || (typeof rawId === "string" && rawId !== "")
			? String(rawId)
			: null;
	if (!externalId) return null;
	const fields = parts.slice(1).map((part) => ({ part, kind: classify(part) }));
	const first = (kind: HeaderPart) =>
		fields.find((f) => f.kind === kind)?.part ?? null;
	return {
		externalId,
		companyName: company.slice(0, 200),
		title: (first("role") ?? "Unknown role").slice(0, 200),
		location: first("place") ?? first("policy"),
		remotePolicy: remotePolicyOf(firstLine),
		postedAt: parseDate(c.created_at),
		applyUrl: `https://news.ycombinator.com/item?id=${externalId}`,
		description: text,
		payMin: null,
		payMax: null,
		payCurrency: null,
	};
}

/** Every top-level comment of the story that parses. */
export function parseHnStory(payload: unknown): ScrapedRole[] {
	const out: ScrapedRole[] = [];
	for (const child of arr(obj(payload).children)) {
		const parsed = parseHnComment(child);
		if (parsed) out.push(parsed);
	}
	return out;
}
