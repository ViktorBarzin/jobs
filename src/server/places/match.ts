/**
 * `jobs.place-match`: the Places a Role's location string names, whatever
 * the spelling ("NYC", "US-NY-New York", "Zurich, CH", "Remote
 * (Switzerland)", "San Francisco, CA; New York, NY"). Pure: the index is
 * built from the `places` and `place_names` rows (match.server.ts loads
 * them), and golden cases live in places.server.test.ts.
 *
 * A location is cut into clauses at `;`, `|`, `•`, `/` (outside brackets),
 * new lines and a lower-case " or ". In each clause, the longest run of words that is a
 * known name becomes a mention: a city, a country, a state or province
 * (context only), a region word or a work-mode word. A city takes the
 * candidate the clause's other mentions agree with ("Paris, TX" is in
 * Texas), else the most populous; mentions that only confirm it ("CA",
 * "United States") are used up. Then:
 * - an office or hybrid clause gives `city:<id>` and its `country:<CC>`,
 *   or `country:<CC>` for a country alone;
 * - a remote clause (a remote word, a region word, or a Role whose policy is
 *   remote and whose clause names no office word) gives `remote:<CC>` for
 *   each country, city or state named and the regions named ("anywhere"
 *   only when nothing else is named); with a remote word but nothing named,
 *   the countries the other clauses name, else `remote:any`, unless the
 *   clause holds a word-like code it could not place ("REMOTE - BE IN"). A
 *   word-like code whose clause holds only it and remote words is its
 *   country ("Remote, IN"); in prose ("REMOTE IN ANY TIMEZONE") it is not.
 * A clause with no mode word takes the previous clause's mode when it names
 * no city ("Remote - US/Canada" is remote in both); else it is remote only
 * when the Role's policy is remote and no clause has a mode word.
 * "Hybrid", "Distributed" and "" name no Place.
 */
import { placeKey } from "#/lib/places";

export interface PlaceRow {
	id: string;
	kind: "city" | "country" | "remote";
	countryCode: string | null;
	admin1: string | null;
	admin1Name: string | null;
	continent: string | null;
	population: number;
}

interface City {
	id: string;
	country: string;
	admin1: string | null;
	population: number;
}
interface Admin1 {
	country: string;
	admin1: string;
}
interface Entry {
	cities: City[];
	country: string | null;
	admin1: Admin1[];
	/** Remote Place ids a region word stands for. */
	region: string[] | null;
	mode: "remote" | "office" | null;
}

export interface PlaceIndex {
	entries: Map<string, Entry>;
	longest: number;
}

const REMOTE_WORDS = [
	"remote",
	"remotely",
	"fully remote",
	"remote first",
	"wfh",
	"work from home",
	"home based",
	"homebased",
	"telecommute",
];
const OFFICE_WORDS = [
	"hybrid",
	"office",
	"in office",
	"onsite",
	"on site",
	"in person",
];
/** Never a Place, even where a city has the name. */
const NOT_PLACES = [
	"distributed",
	"flexible",
	"full time",
	"part time",
	"multiple locations",
	"various",
	"headquarters",
	"hq",
	"home",
	"field",
	"n a",
	"tbd",
	"virtual",
	"none",
	"other",
	"central",
	"north",
	"south",
	"east",
	"west",
	"northeast",
	"northwest",
	"southeast",
	"southwest",
	"midwest",
	"east coast",
	"west coast",
];
/** Capitals that are job words, not country or state codes. */
const NOT_CODES = new Set(["ai", "ml", "hr", "qa", "ux", "ui", "pm", "am"]);
/**
 * Codes that are also English words: in "MUST BE BASED IN LA" they are
 * words, so they only confirm or narrow another name ("IN-Pune",
 * "BE-Belgium-Remote") and never name a Place alone.
 */
const WORD_CODES = new Set([
	"an",
	"as",
	"at",
	"be",
	"by",
	"do",
	"go",
	"hi",
	"id",
	"in",
	"is",
	"it",
	"me",
	"my",
	"no",
	"ok",
	"on",
	"or",
	"so",
	"to",
]);
/**
 * Cities named like a common word: only a city when the clause names its
 * country or state too ("Reading, UK"), never alone.
 */
export const COMMON_WORD_CITIES = new Set([
	"mobile",
	"reading",
	"bath",
	"split",
	"nice",
	"orange",
	"normal",
	"enterprise",
	"independence",
	"opportunity",
	"university",
	"union",
	"federal",
	"marina",
	"spring",
	"time",
	"commerce",
	"liberty",
	"progress",
	"industry",
	"lake",
	"garden",
	"metro",
	"remote",
	"hybrid",
	"global",
	"distributed",
	"rest",
	"of",
	"best",
	"march",
	"sale",
	"police",
	"bar",
	"hub",
]);
const CA_PROVINCES: Record<string, string> = {
	ab: "01",
	bc: "02",
	mb: "03",
	nb: "04",
	nl: "05",
	ns: "07",
	on: "08",
	pe: "09",
	qc: "10",
	sk: "11",
	yt: "12",
	nt: "13",
	nu: "14",
};
const AU_STATES: Record<string, string> = {
	act: "01",
	nsw: "02",
	nt: "03",
	qld: "04",
	sa: "05",
	tas: "06",
	vic: "07",
	wa: "08",
};
/** States and provinces whose name alone gives their country. */
const STANDALONE_ADMIN1 = new Set(["US", "CA", "AU"]);
/**
 * A state or province name alone is the state, not a smaller city of that
 * name ("Ontario", "Virginia", "Victoria"), unless the city is this big
 * ("New York", "Washington").
 */
const CITY_OVER_STATE = 500_000;
const ALWAYS_REMOTE_REGIONS: Record<string, string[]> = {
	eu: ["remote:EU"],
	"european union": ["remote:EU"],
	emea: ["remote:EMEA"],
	apac: ["remote:APAC"],
	"asia pacific": ["remote:APAC"],
	asia: ["remote:APAC"],
	anywhere: ["remote:any"],
	worldwide: ["remote:any"],
	global: ["remote:any"],
	globally: ["remote:any"],
	international: ["remote:any"],
	"rest of world": ["remote:any"],
	"rest of the world": ["remote:any"],
	"north america": ["remote:US", "remote:CA", "remote:MX"],
	"middle east": [
		"remote:AE",
		"remote:BH",
		"remote:IL",
		"remote:JO",
		"remote:KW",
		"remote:LB",
		"remote:OM",
		"remote:QA",
		"remote:SA",
		"remote:TR",
	],
	nordics: ["remote:SE", "remote:NO", "remote:DK", "remote:FI", "remote:IS"],
	nordic: ["remote:SE", "remote:NO", "remote:DK", "remote:FI", "remote:IS"],
	scandinavia: ["remote:SE", "remote:NO", "remote:DK"],
	dach: ["remote:DE", "remote:AT", "remote:CH"],
	benelux: ["remote:BE", "remote:NL", "remote:LU"],
	anz: ["remote:AU", "remote:NZ"],
};
const CENTRAL_AMERICA = ["MX", "GT", "BZ", "SV", "HN", "NI", "CR", "PA"];

function emptyEntry(): Entry {
	return { cities: [], country: null, admin1: [], region: null, mode: null };
}

/** The lookup table, from every `city` and `country` row and their names. */
export function buildPlaceIndex(
	rows: readonly PlaceRow[],
	names: readonly (readonly [key: string, placeId: string])[],
): PlaceIndex {
	const entries = new Map<string, Entry>();
	const entry = (key: string) => {
		let e = entries.get(key);
		if (!e) {
			e = emptyEntry();
			entries.set(key, e);
		}
		return e;
	};
	const byId = new Map(rows.map((r) => [r.id, r]));
	const continents = new Map<string, string[]>();
	for (const r of rows) {
		if (r.kind !== "country" || !r.countryCode) continue;
		const list = continents.get(r.continent ?? "") ?? [];
		list.push(r.countryCode);
		continents.set(r.continent ?? "", list);
		entry(r.countryCode.toLowerCase()).country = r.countryCode;
	}
	for (const [key, placeId] of names) {
		const row = byId.get(placeId);
		if (!row?.countryCode) continue;
		if (row.kind === "country") entry(key).country = row.countryCode;
		else if (row.kind === "city")
			entry(key).cities.push({
				id: row.id,
				country: row.countryCode,
				admin1: row.admin1,
				population: row.population,
			});
	}
	const admin1Seen = new Set<string>();
	for (const r of rows) {
		if (r.kind !== "city" || !r.countryCode || !r.admin1 || !r.admin1Name)
			continue;
		const id = `${r.countryCode}.${r.admin1}`;
		if (admin1Seen.has(id)) continue;
		admin1Seen.add(id);
		const a = { country: r.countryCode, admin1: r.admin1 };
		entry(placeKey(r.admin1Name)).admin1.push(a);
		if (r.countryCode === "US") entry(r.admin1.toLowerCase()).admin1.push(a);
	}
	for (const [code, admin1] of Object.entries(CA_PROVINCES))
		entry(code).admin1.push({ country: "CA", admin1 });
	for (const [code, admin1] of Object.entries(AU_STATES))
		entry(code).admin1.push({ country: "AU", admin1 });

	const remoteOf = (codes: readonly string[]) =>
		codes.map((c) => `remote:${c}`);
	const europe = continents.get("EU") ?? [];
	const regions: Record<string, string[]> = {
		...ALWAYS_REMOTE_REGIONS,
		// Europe is wider than the EU: the EU region and each other European country.
		europe: ["remote:EU", ...remoteOf(europe)],
		european: ["remote:EU", ...remoteOf(europe)],
		amer: remoteOf([
			...(continents.get("NA") ?? []),
			...(continents.get("SA") ?? []),
		]),
		americas: remoteOf([
			...(continents.get("NA") ?? []),
			...(continents.get("SA") ?? []),
		]),
		latam: remoteOf([...(continents.get("SA") ?? []), ...CENTRAL_AMERICA]),
		"latin america": remoteOf([
			...(continents.get("SA") ?? []),
			...CENTRAL_AMERICA,
		]),
		"south america": remoteOf(continents.get("SA") ?? []),
		africa: remoteOf(continents.get("AF") ?? []),
		oceania: remoteOf(continents.get("OC") ?? []),
	};
	for (const [key, ids] of Object.entries(regions)) {
		const e = entry(key);
		e.region = ids;
		e.cities = [];
		e.country = null;
	}
	for (const word of REMOTE_WORDS) {
		const e = entry(word);
		Object.assign(e, emptyEntry(), { mode: "remote" });
	}
	for (const word of OFFICE_WORDS) {
		const e = entry(word);
		Object.assign(e, emptyEntry(), { mode: "office" });
	}
	// Matched as a whole, so no city hides inside ("Full-time" is not Time, NO).
	for (const word of NOT_PLACES) entries.set(word, emptyEntry());
	let longest = 1;
	for (const key of entries.keys())
		longest = Math.max(longest, key.split(" ").length);
	return { entries, longest: Math.min(longest, 8) };
}

interface Token {
	key: string;
	upper: boolean;
}
interface Mention {
	key: string;
	entry: Entry;
	/** The words the name spans. */
	width: number;
}
type Anchor =
	| { kind: "city"; city: City }
	| { kind: "country"; country: string }
	| { kind: "admin1"; admin1: Admin1 };

/**
 * Clauses at `;`, `|`, bullets, new lines, a lower-case " or ", and `/`
 * outside brackets. "OR" in capitals is Oregon ("Salem, OR or Remote").
 */
function clauses(location: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let current = "";
	for (const ch of location) {
		if (ch === "(" || ch === "[") depth += 1;
		if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
		if (";|•·\n".includes(ch) || (ch === "/" && depth === 0)) {
			out.push(current);
			current = "";
		} else current += ch;
	}
	out.push(current);
	return out
		.flatMap((c) => c.split(/\s+or\s+/))
		.map((c) => c.trim())
		.filter(Boolean);
}

/** Parts at commas, brackets and spaced dashes; names never span them. */
function parts(clause: string): Token[][] {
	return clause
		.split(/[,()[\]]|\s[-–—]\s|:/)
		.map((part) =>
			part
				.split(/[^\p{L}\p{N}.'’]+/u)
				.filter(Boolean)
				.map((raw) => ({
					key: placeKey(raw),
					upper: /\p{L}/u.test(raw) && raw === raw.toUpperCase(),
				}))
				.filter((t) => t.key !== ""),
		)
		.filter((p) => p.length > 0);
}

function mentions(index: PlaceIndex, clause: string): Mention[] {
	const out: Mention[] = [];
	for (const tokens of parts(clause)) {
		let i = 0;
		while (i < tokens.length) {
			let found: Mention | null = null;
			let width = 0;
			for (let n = Math.min(index.longest, tokens.length - i); n >= 1; n--) {
				const run = tokens.slice(i, i + n);
				const key = run.map((t) => t.key).join(" ");
				const entry = index.entries.get(key);
				if (!entry) continue;
				const upper = run[0]?.upper ?? false;
				// Two letters ("CA", "NY", "SF") only in capitals, and never
				// a tech word ("AI", "ML"); a country code ("CAN") only in
				// capitals.
				if (n === 1 && key.length <= 2 && (!upper || NOT_CODES.has(key)))
					continue;
				found =
					n === 1 && key.length === 3 && !upper && entry.country
						? { key, entry: { ...entry, country: null }, width: n }
						: { key, entry, width: n };
				width = n;
				break;
			}
			if (found) {
				out.push(found);
				i += width;
			} else i += 1;
		}
	}
	return out;
}

function confirms(m: Mention, anchor: Anchor): boolean {
	const { country, admin1 } = m.entry;
	switch (anchor.kind) {
		case "city":
			return (
				country === anchor.city.country ||
				admin1.some(
					(a) =>
						a.country === anchor.city.country &&
						a.admin1 === anchor.city.admin1,
				)
			);
		case "country":
			return (
				country === anchor.country ||
				admin1.some((a) => a.country === anchor.country)
			);
		case "admin1":
			return country === anchor.admin1.country;
	}
}

function namesCountry(m: Mention, country: string): boolean {
	return (
		m.entry.country === country ||
		m.entry.admin1.some((a) => a.country === country)
	);
}

function inAnchor(city: City, a: Anchor): boolean {
	if (a.kind === "country") return city.country === a.country;
	if (a.kind === "admin1")
		return city.country === a.admin1.country && city.admin1 === a.admin1.admin1;
	return false;
}

function agreesWith(m: Mention, city: City): boolean {
	return confirms(m, { kind: "city", city });
}

function pickCity(
	m: Mention,
	others: readonly Mention[],
	everywhere: readonly Mention[],
): { city: City; context: number } | null {
	let best: { city: City; context: number } | null = null;
	for (const city of m.entry.cities) {
		const context =
			2 * others.filter((o) => agreesWith(o, city)).length +
			everywhere.filter((o) => o !== m && agreesWith(o, city)).length;
		if (
			!best ||
			context > best.context ||
			(context === best.context && city.population > best.city.population)
		)
			best = { city, context };
	}
	return best;
}

interface ClauseResult {
	/** From the clause's own words; null when it has none. */
	remote: boolean | null;
	hasCity: boolean;
	anchors: Anchor[];
	regions: string[];
	explicitRemote: boolean;
	/** A word-like code ("IN", "BE") the clause could not place. */
	unplacedCode: boolean;
}

function readClause(
	found: readonly Mention[],
	everywhere: readonly Mention[],
	words: number,
): ClauseResult {
	const anchors: Anchor[] = [];
	const regions: string[] = [];
	let remoteWord = false;
	let officeWord = false;
	const used = new Set<Mention>();
	for (const m of found) {
		if (m.entry.mode === "remote") remoteWord = true;
		if (m.entry.mode === "office") officeWord = true;
		if (m.entry.region) regions.push(...m.entry.region);
	}
	for (const m of found) {
		if (m.entry.mode || m.entry.region || WORD_CODES.has(m.key)) continue;
		// "US-NY-New York", "JP-Tokyo": a city after its country or state
		// takes that anchor's place.
		const upgraded = anchors.findIndex(
			(a) => a.kind !== "city" && m.entry.cities.some((c) => inAnchor(c, a)),
		);
		const outer = anchors[upgraded];
		if (outer) {
			const city = m.entry.cities
				.filter((c) => inAnchor(c, outer))
				.sort((x, y) => y.population - x.population)[0];
			if (city) {
				anchors[upgraded] = { kind: "city", city };
				continue;
			}
		}
		if (anchors.some((a) => confirms(m, a))) {
			used.add(m);
			continue;
		}
		const others = found.filter((o) => o !== m && !used.has(o));
		const pick = pickCity(m, others, everywhere);
		const { country } = m.entry;
		if (pick) {
			const cityState = country !== null && pick.city.country === country;
			const countryFirst = country !== null && !cityState && pick.context === 0;
			const commonWord = COMMON_WORD_CITIES.has(m.key) && pick.context === 0;
			const stateFirst =
				pick.context === 0 &&
				pick.city.population < CITY_OVER_STATE &&
				m.key.length > 3 &&
				m.entry.admin1.some((a) => STANDALONE_ADMIN1.has(a.country));
			if (!countryFirst && !commonWord && !stateFirst) {
				anchors.push({ kind: "city", city: pick.city });
				continue;
			}
		}
		// A state the clause places ("Georgia, USA", "Remote, CA, US") beats
		// a country of that name; a full name may be placed by another
		// clause ("Remote - Georgia; Remote - New York"), a code may not
		// ("US-Remote; CA-Remote" is Canada).
		const context = m.key.length > 3 ? everywhere : others;
		const placed = m.entry.admin1.find((a) =>
			context.some((o) => o !== m && namesCountry(o, a.country)),
		);
		if (placed && placed.country !== country) {
			anchors.push({ kind: "admin1", admin1: placed });
			continue;
		}
		if (country) {
			anchors.push({ kind: "country", country });
			continue;
		}
		const admin1 = m.entry.admin1.find((a) => STANDALONE_ADMIN1.has(a.country));
		if (admin1) anchors.push({ kind: "admin1", admin1 });
	}
	// "Remote, IN", "IN-Remote": a word-like code is its country (or state)
	// only when it and remote words are the clause's every word; in prose
	// ("REMOTE IN ANY TIMEZONE", "REMOTE AT HOME") it stays a word.
	const codes = found.filter((m) => WORD_CODES.has(m.key));
	const code = codes[0];
	const codeAndRemoteOnly =
		found.every((m) => m.key === code?.key || m.entry.mode === "remote") &&
		found.reduce((n, m) => n + m.width, 0) === words;
	if (
		code &&
		remoteWord &&
		codeAndRemoteOnly &&
		anchors.length === 0 &&
		regions.length === 0
	) {
		const admin1 = code.entry.admin1.find((a) =>
			STANDALONE_ADMIN1.has(a.country),
		);
		if (code.entry.country)
			anchors.push({ kind: "country", country: code.entry.country });
		else if (admin1) anchors.push({ kind: "admin1", admin1 });
	}
	const regionWord = regions.length > 0;
	// "Remote - Anywhere in the US", "Anywhere in Europe": a named country or
	// region narrows "anywhere".
	const narrowed =
		anchors.length > 0 || regions.some((r) => r !== "remote:any")
			? regions.filter((r) => r !== "remote:any")
			: regions;
	return {
		remote: remoteWord || regionWord ? true : officeWord ? false : null,
		hasCity: anchors.some((a) => a.kind === "city"),
		anchors,
		regions: narrowed,
		explicitRemote: remoteWord || regionWord,
		unplacedCode: codes.length > 0 && anchors.length === 0,
	};
}

function countryOfAnchor(a: Anchor): string {
	return a.kind === "city"
		? a.city.country
		: a.kind === "country"
			? a.country
			: a.admin1.country;
}

/**
 * The Place ids a Role's location names, sorted; empty when it names none.
 * `remotePolicy` "remote" makes a clause with no mode word remote.
 */
export function matchPlaces(
	index: PlaceIndex,
	location: string | null | undefined,
	remotePolicy: string | null = null,
): string[] {
	if (!location?.trim()) return [];
	const cut = clauses(location).map((c) => ({
		found: mentions(index, c),
		words: parts(c).flat().length,
	}));
	const everywhere = cut.flatMap((c) => c.found);
	const read = cut.map((c) => readClause(c.found, everywhere, c.words));
	const out = new Set<string>();
	// The policy speaks only for a location with no mode word of its own:
	// "Cardiff, London or Remote (UK)" is office in Cardiff and London.
	const policyRemote =
		remotePolicy === "remote" && read.every((c) => c.remote === null);
	let previous: boolean | null = null;
	read.forEach((clause, i) => {
		const remote =
			clause.remote ?? (clause.hasCity ? null : previous) ?? policyRemote;
		previous = remote;
		if (!remote) {
			for (const a of clause.anchors) {
				if (a.kind === "city") out.add(a.city.id);
				out.add(`country:${countryOfAnchor(a)}`);
			}
			return;
		}
		for (const a of clause.anchors) out.add(`remote:${countryOfAnchor(a)}`);
		for (const r of clause.regions) out.add(r);
		if (clause.anchors.length > 0 || clause.regions.length > 0) return;
		if (!clause.explicitRemote) return;
		const elsewhere = read
			.filter((_, j) => j !== i)
			.flatMap((c) => c.anchors.map(countryOfAnchor));
		if (elsewhere.length === 0 && !clause.unplacedCode) out.add("remote:any");
		for (const c of elsewhere) out.add(`remote:${c}`);
	});
	return [...out].sort();
}
