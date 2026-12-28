/**
 * Writes the Places data migration (`profile.location-search`) from the
 * GeoNames dump (CC BY 4.0, https://www.geonames.org/):
 *
 *   bun scripts/places/generate.ts <geonames dir> <out .sql>
 *
 * <geonames dir> holds cities15000.txt, countryInfo.txt,
 * admin1CodesASCII.txt and alternateNamesV2.txt from
 * https://download.geonames.org/export/dump/ (unzipped). Keep it outside
 * the repo. The output is plain INSERTs into `places` and `place_names`,
 * deterministic for the same input.
 *
 * What it keeps:
 * - every city in cities15000 except sections, historical, abandoned and
 *   destroyed places (feature codes PPLX, PPLH, PPLQ, PPLW); the five New
 *   York boroughs fold into New York City, their names becoming its names;
 * - every country in countryInfo, and a remote Place for each;
 * - the remote regions EU, EMEA, APAC and anywhere;
 * - names: the GeoNames name and ASCII name, alternate names in English,
 *   abbreviations and the country's own languages that are Latin script,
 *   not historic and not colloquial, at least 4 letters; the ISO 3166
 *   alpha-3 code of each country; plus the aliases below.
 */
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { placeKey } from "#/lib/places";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
	console.error(
		"usage: bun scripts/places/generate.ts <geonames dir> <out .sql>",
	);
	process.exit(2);
}

const DROPPED_FEATURES = new Set(["PPLX", "PPLH", "PPLQ", "PPLW"]);
const NYC = 5128581;
/** Boroughs whose Roles are New York City Roles. */
const FOLD_INTO: Record<number, number> = {
	5125771: NYC, // Manhattan
	5110302: NYC, // Brooklyn
	5133273: NYC, // Queens
	5110266: NYC, // The Bronx
	5139568: NYC, // Staten Island
};
/** Names job boards use that GeoNames lacks or keeps out of the filter above. */
const CITY_ALIASES: Record<number, { name: string; aliases: string[] }> = {
	5391959: {
		name: "San Francisco",
		aliases: [
			"SF",
			"San Fran",
			"Bay Area",
			"SF Bay Area",
			"San Francisco Bay Area",
		],
	},
	4140963: { name: "Washington", aliases: ["DC", "Washington DC"] },
	5128581: { name: "New York City", aliases: ["NYC", "New York", "NY City"] },
	1277333: { name: "Bengaluru", aliases: ["Bangalore"] },
	1270642: { name: "Gurugram", aliases: ["Gurgaon"] },
	1275339: { name: "Mumbai", aliases: ["Bombay"] },
	1264527: { name: "Chennai", aliases: ["Madras"] },
	2759794: { name: "Amsterdam", aliases: ["Amsterdam Area"] },
	2643743: {
		name: "London",
		aliases: ["Greater London", "City of London", "London Area"],
	},
	1880252: { name: "Singapore", aliases: ["Singapore City"] },
};
const COUNTRY_ALIASES: Record<string, string[]> = {
	GB: [
		"UK",
		"U.K.",
		"Great Britain",
		"Britain",
		"England",
		"Scotland",
		"Wales",
		"Northern Ireland",
		"United Kingdom",
	],
	US: [
		"USA",
		"U.S.A.",
		"U.S.",
		"US",
		"United States of America",
		"United States",
	],
	AE: ["UAE", "U.A.E."],
	KR: ["Korea", "South Korea", "Republic of Korea"],
	CZ: ["Czech Republic", "Czechia"],
	NL: ["Holland", "The Netherlands", "Netherlands"],
	TR: ["Turkey", "Turkiye"],
	CN: ["Mainland China", "PRC"],
	VN: ["Vietnam", "Viet Nam"],
	RU: ["Russia", "Russian Federation"],
	CI: ["Ivory Coast", "Cote d'Ivoire"],
	HK: ["Hong Kong SAR"],
	TW: ["Taiwan"],
	MK: ["North Macedonia", "Macedonia"],
	CD: ["DR Congo", "DRC"],
	PH: ["Philippines"],
};
const EU = new Set(
	"AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(
		" ",
	),
);
/** Middle East and Caucasus: EMEA, though GeoNames files them under Asia. */
const MIDDLE_EAST = new Set(
	"AE BH IL IQ IR JO KW LB OM PS QA SA SY TR YE CY GE AM AZ".split(" "),
);
const REGIONS: {
	code: string;
	label: string;
	names: string[];
	population: number;
}[] = [
	{
		code: "any",
		label: "Remote, anywhere",
		names: ["Remote", "Anywhere", "Worldwide", "Global", "Remote anywhere"],
		population: 4e10,
	},
	{
		code: "EMEA",
		label: "Remote, EMEA",
		names: ["EMEA", "Remote EMEA"],
		population: 3e10,
	},
	{
		code: "APAC",
		label: "Remote, APAC",
		names: ["APAC", "Asia Pacific", "Remote APAC"],
		population: 2e10,
	},
	{
		code: "EU",
		label: "Remote, EU",
		names: ["EU", "European Union", "Europe", "Remote EU", "Remote Europe"],
		population: 1e10,
	},
];
const MIN_ALIAS_KEY = 4;
const MAX_KEY = 60;
const LATIN = /^[\p{Script=Latin}\p{M}\d\s.,'’\-()&]+$/u;

type Value = string | number | string[] | null;
type Row = Record<string, Value>;

function tsv(file: string): string[][] {
	return readFileSync(join(dir as string, file), "utf8")
		.split("\n")
		.filter((line) => line !== "" && !line.startsWith("#"))
		.map((line) => line.split("\t"));
}

interface Country {
	code: string;
	code3: string;
	name: string;
	continent: string;
	population: number;
	languages: Set<string>;
	geonameId: number;
}
const countries = new Map<string, Country>();
for (const c of tsv("countryInfo.txt")) {
	const code = c[0] ?? "";
	countries.set(code, {
		code,
		code3: c[1] ?? "",
		name: c[4] ?? code,
		continent: c[8] ?? "",
		population: Number(c[7] ?? 0),
		languages: new Set(
			(c[15] ?? "")
				.split(",")
				.map((l) => l.split("-")[0] ?? "")
				.filter(Boolean),
		),
		geonameId: Number(c[16] ?? 0),
	});
}

const admin1 = new Map<string, string>();
for (const a of tsv("admin1CodesASCII.txt")) admin1.set(a[0] ?? "", a[1] ?? "");

interface City {
	id: number;
	name: string;
	country: string;
	admin1: string;
	admin1Name: string | null;
	population: number;
	keys: Set<string>;
}
const cities = new Map<number, City>();
const foldedNames = new Map<number, string[]>();
for (const c of tsv("cities15000.txt")) {
	const id = Number(c[0]);
	const feature = c[7] ?? "";
	const country = c[8] ?? "";
	if (DROPPED_FEATURES.has(feature) || !countries.has(country)) continue;
	const name = c[1] ?? "";
	const code = c[10] ?? "";
	const target = FOLD_INTO[id];
	if (target !== undefined) {
		foldedNames.set(target, [
			...(foldedNames.get(target) ?? []),
			placeKey(name),
			placeKey(c[2] ?? ""),
		]);
		continue;
	}
	cities.set(id, {
		id,
		name,
		country,
		admin1: code,
		admin1Name: admin1.get(`${country}.${code}`) ?? null,
		population: Number(c[14] ?? 0),
		keys: new Set([placeKey(name), placeKey(c[2] ?? "")].filter(Boolean)),
	});
}
for (const [id, { name, aliases }] of Object.entries(CITY_ALIASES)) {
	const city = cities.get(Number(id));
	if (city?.name !== name)
		throw new Error(`city ${id} is ${city?.name}, expected ${name}`);
	for (const alias of aliases) city.keys.add(placeKey(alias));
}

const countryById = new Map<number, Country>();
for (const c of countries.values()) countryById.set(c.geonameId, c);
const countryKeys = new Map<string, Set<string>>();
for (const c of countries.values())
	countryKeys.set(
		c.code,
		new Set([
			placeKey(c.name),
			placeKey(c.code3),
			...(COUNTRY_ALIASES[c.code] ?? []).map(placeKey),
		]),
	);

// alternateNamesV2: id, geonameid, lang, name, preferred, short, colloquial, historic, from, to
const lines = createInterface({
	input: createReadStream(join(dir, "alternateNamesV2.txt")),
	crlfDelay: Number.POSITIVE_INFINITY,
});
for await (const line of lines) {
	const f = line.split("\t");
	const geonameId = Number(f[1]);
	const city = cities.get(geonameId);
	const country = city ? undefined : countryById.get(geonameId);
	if (!city && !country) continue;
	const lang = f[2] ?? "";
	const name = f[3] ?? "";
	if (f[6] === "1" || f[7] === "1" || f[8] || f[9]) continue;
	if (!LATIN.test(name)) continue;
	const key = placeKey(name);
	if (key.length < MIN_ALIAS_KEY || key.length > MAX_KEY || /^\d+$/.test(key))
		continue;
	if (city) {
		const local = countries.get(city.country)?.languages.has(lang) ?? false;
		if (lang === "en" || lang === "abbr" || local) city.keys.add(key);
	} else if (country && (lang === "en" || lang === "abbr"))
		countryKeys.get(country.code)?.add(key);
}
for (const [id, keys] of foldedNames)
	for (const key of keys) cities.get(id)?.keys.add(key);

// A city name that is a country's name is that country's, unless the city is
// in it (Singapore, Hong Kong, Luxembourg).
const countryOf = new Map<string, string>();
for (const [code, keys] of countryKeys)
	for (const key of keys) countryOf.set(key, code);
for (const city of cities.values())
	for (const key of city.keys) {
		const owner = countryOf.get(key);
		if (owner && owner !== city.country) city.keys.delete(key);
	}

// Labels: "Name, Country"; with the admin1 name too when the country has
// another kept city of the same name.
const sameName = new Map<string, number>();
for (const city of cities.values()) {
	const k = `${city.country}|${placeKey(city.name)}`;
	sameName.set(k, (sameName.get(k) ?? 0) + 1);
}
function cityLabel(city: City): string {
	const country = countries.get(city.country)?.name ?? city.country;
	const twin =
		(sameName.get(`${city.country}|${placeKey(city.name)}`) ?? 0) > 1;
	return twin && city.admin1Name
		? `${city.name}, ${city.admin1Name}, ${country}`
		: `${city.name}, ${country}`;
}

function regionsOf(code: string, continent: string): string[] {
	const out: string[] = [];
	if (EU.has(code)) out.push("remote:EU");
	if (continent === "EU" || continent === "AF" || MIDDLE_EAST.has(code))
		out.push("remote:EMEA");
	else if (continent === "AS" || continent === "OC") out.push("remote:APAC");
	out.push("remote:any");
	return out;
}

const placeRows: Row[] = [];
const nameRows: [string, string][] = [];
function addNames(id: string, keys: Iterable<string>) {
	for (const key of new Set(keys)) if (key) nameRows.push([key, id]);
}
for (const r of REGIONS) {
	const id = `remote:${r.code}`;
	placeRows.push({
		id,
		kind: "remote",
		name: r.label,
		label: r.label,
		country_code: null,
		admin1: null,
		admin1_name: null,
		continent: null,
		regions:
			r.code === "any"
				? []
				: r.code === "EU"
					? ["remote:EMEA", "remote:any"]
					: ["remote:any"],
		population: r.population,
	});
	addNames(id, r.names.map(placeKey));
}
for (const c of [...countries.values()].sort((a, b) =>
	a.code.localeCompare(b.code),
)) {
	const keys = [...(countryKeys.get(c.code) ?? [])];
	placeRows.push({
		id: `country:${c.code}`,
		kind: "country",
		name: c.name,
		label: c.name,
		country_code: c.code,
		admin1: null,
		admin1_name: null,
		continent: c.continent,
		regions: [],
		population: c.population,
	});
	addNames(`country:${c.code}`, keys);
	const remote = `Remote, ${c.name}`;
	placeRows.push({
		id: `remote:${c.code}`,
		kind: "remote",
		name: remote,
		label: remote,
		country_code: c.code,
		admin1: null,
		admin1_name: null,
		continent: c.continent,
		regions: regionsOf(c.code, c.continent),
		population: c.population,
	});
	addNames(`remote:${c.code}`, [...keys, ...keys.map((k) => `remote ${k}`)]);
}
for (const city of [...cities.values()].sort((a, b) => a.id - b.id)) {
	const id = `city:${city.id}`;
	placeRows.push({
		id,
		kind: "city",
		name: city.name,
		label: cityLabel(city),
		country_code: city.country,
		admin1: city.admin1 || null,
		admin1_name: city.admin1Name,
		continent: null,
		regions: [],
		population: city.population,
	});
	addNames(id, city.keys);
}

function literal(value: Value): string {
	if (value === null) return "NULL";
	if (typeof value === "number") return String(value);
	if (Array.isArray(value)) return `'{${value.join(",")}}'`;
	return `'${value.replace(/'/g, "''")}'`;
}
const CHUNK = 2_000;
function inserts(table: string, columns: string[], rows: Value[][]): string[] {
	const out: string[] = [];
	for (let i = 0; i < rows.length; i += CHUNK)
		out.push(
			`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES\n${rows
				.slice(i, i + CHUNK)
				.map((r) => `(${r.map(literal).join(",")})`)
				.join(",\n")};`,
		);
	return out;
}
const placeColumns = [
	"id",
	"kind",
	"name",
	"label",
	"country_code",
	"admin1",
	"admin1_name",
	"continent",
	"regions",
	"population",
];
const statements = [
	...inserts(
		"places",
		placeColumns,
		placeRows.map((r) => placeColumns.map((c) => r[c] ?? null)),
	),
	...inserts("place_names", ["key", "place_id"], nameRows),
];
writeFileSync(
	out,
	`-- profile.location-search: the Places, written by scripts/places/generate.ts
-- from GeoNames (https://www.geonames.org/, CC BY 4.0). Do not edit by hand:
-- rerun the script and add a new migration to refresh them.
${statements.join("\n--> statement-breakpoint\n")}\n`,
);
console.log(
	JSON.stringify({
		places: placeRows.length,
		cities: cities.size,
		countries: countries.size,
		names: nameRows.length,
	}),
);
