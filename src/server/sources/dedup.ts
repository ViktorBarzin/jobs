/**
 * The Role dedup key (`jobs.dedupe`), ported from job-hunter's `dedup.py`
 * so imported and new Roles share keys (research R7): the first 16 hex of
 * sha256("company slug|title|location") over normalised parts.
 *
 * Python's `re` is Unicode-aware and JS's is not, so each construct is
 * spelled out: `\w` is `[\p{L}\p{N}_]`, `\s` and `str.strip()` use Python's
 * whitespace set, `.` excludes only "\n", and `$` also matches before a
 * final "\n". The golden table in dedup.test.ts was computed by CPython.
 */
import { createHash } from "node:crypto";

/** Python's `str.isspace()` set, which `\s` and `strip()` use. */
const PY_SPACE =
	"\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WORD = "\\p{L}\\p{N}_";

/** Longest first, so "senior staff" goes before "senior". */
const SENIORITY_TOKENS = [
	"senior staff",
	"principal",
	"staff",
	"senior",
	"sr.",
	"sr",
	"lead",
	"junior",
	"jr.",
	"jr",
	"graduate",
	"intern",
	"ii",
	"iii",
	"iv",
	"vi",
	"vii",
	"viii",
] as const;

const LONDON_ALIASES = [
	"london area, united kingdom",
	"london, england, united kingdom",
	"greater london, united kingdom",
	"greater london",
	"london, uk",
	"london, england",
	"london, gb",
] as const;

const PARENTHETICAL = new RegExp(`[${PY_SPACE}]*\\([^)]*\\)`, "gu");
/** Python `,.*$`: `.` stops at "\n"; `$` is the end or just before a final "\n". */
const COMMA_SUFFIX = /,[^\n]*(?=\n?$)/u;
const SPACES = new RegExp(`[${PY_SPACE}]+`, "gu");
const STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "gu");

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const isWordChar = (ch: string) => new RegExp(`[${WORD}]`, "u").test(ch);

/** Python `\b<token>\b`: each `\b` depends on whether the token's edge is a word character. */
function tokenPattern(token: string): RegExp {
	const first = token.charAt(0);
	const last = token.charAt(token.length - 1);
	const before = isWordChar(first) ? `(?<![${WORD}])` : `(?<=[${WORD}])`;
	const after = isWordChar(last) ? `(?![${WORD}])` : `(?=[${WORD}])`;
	return new RegExp(`${before}${escapeRegExp(token)}${after}`, "gu");
}

const TOKEN_PATTERNS = SENIORITY_TOKENS.map(tokenPattern);

/** Python `str.strip()`. */
function pyStrip(text: string): string {
	return text.replace(STRIP, "");
}

/** Lower case, without seniority words, parenthetical qualifiers or a comma suffix. */
export function normaliseTitle(title: string): string {
	let t = pyStrip(title.toLowerCase());
	t = t.replace(PARENTHETICAL, "");
	t = t.replace(COMMA_SUFFIX, "");
	for (const pattern of TOKEN_PATTERNS) t = t.replace(pattern, "");
	return pyStrip(t.replace(SPACES, " "));
}

/** London variants become "london"; otherwise the part before the first comma. */
export function normaliseLocation(location: string | null | undefined): string {
	if (!location) return "";
	const loc = pyStrip(location.toLowerCase());
	if (LONDON_ALIASES.some((alias) => loc.includes(alias))) return "london";
	return pyStrip(loc.replace(COMMA_SUFFIX, ""));
}

export function normaliseCompanySlug(slug: string): string {
	return slug
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** The 16-hex `roles.dedup_key`. */
export function makeDedupKey(
	companySlug: string,
	title: string,
	location: string | null | undefined,
): string {
	const canonical = [
		normaliseCompanySlug(companySlug),
		normaliseTitle(title),
		normaliseLocation(location),
	].join("|");
	return createHash("sha256")
		.update(canonical, "utf8")
		.digest("hex")
		.slice(0, 16);
}
