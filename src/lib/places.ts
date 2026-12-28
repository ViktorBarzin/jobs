/**
 * Places (`profile.location-search`, `jobs.place-match`, GLOSSARY "Place"):
 * a city, a country, or remote work from a country or region. The ids, the
 * name key shared by search, matching and the generator
 * (scripts/places/generate.ts), and the GeoNames attribution. Pure and
 * client-safe.
 *
 * Ids:
 * - `city:<GeoNames id>`, e.g. `city:2643743` (London, GB);
 * - `country:<ISO 3166 code>`, e.g. `country:CH`;
 * - `remote:<ISO 3166 code>`, or a region: `remote:EU`, `remote:EMEA`,
 *   `remote:APAC`, `remote:any` ("Remote, anywhere").
 */
import { z } from "zod";

export const REMOTE_REGIONS = ["EU", "EMEA", "APAC", "any"] as const;
export type RemoteRegion = (typeof REMOTE_REGIONS)[number];

export type PlaceKind = "city" | "country" | "remote";

export const MAX_TARGET_PLACES = 10;

/** Every Place id: `city:<n>`, `country:<CC>`, `remote:<CC or region>`. */
export const PLACE_ID =
	/^(city:\d{1,10}|country:[A-Z]{2}|remote:([A-Z]{2}|EU|EMEA|APAC|any))$/;

export const placeId = z
	.string()
	.trim()
	.regex(PLACE_ID, "is not a Place id, e.g. city:2643743 or remote:GB");

/** A Place as the UI and the agent API show it. */
export interface PlaceView {
	id: string;
	kind: PlaceKind;
	/** "Zürich, Switzerland", "Switzerland", "Remote, Switzerland". */
	label: string;
}

export const placeView = z.object({
	id: placeId,
	kind: z.enum(["city", "country", "remote"]),
	label: z.string().min(1).max(200),
});

export const MAX_PLACE_QUERY = 80;
export const PLACE_SEARCH_LIMIT = 8;

/** Shown under every Place search field (GeoNames is CC BY 4.0). */
export const PLACES_ATTRIBUTION = "Places from GeoNames";
export const GEONAMES_URL = "https://www.geonames.org/";

/** Letters NFKD does not split into a base letter and a mark. */
const FOLD: Record<string, string> = {
	ß: "ss",
	æ: "ae",
	ø: "o",
	œ: "oe",
	đ: "d",
	ð: "d",
	ł: "l",
	ı: "i",
	þ: "th",
};

/**
 * The key a name is searched and matched by: no accents, lower case, `&`
 * as "and", dots and apostrophes dropped ("D.C." is "dc", "Xi'an" is
 * "xian"), every other run of non-letters one space. "Zürich" and "Zurich"
 * share the key "zurich"; "US-NY-New York" becomes "us ny new york".
 */
export function placeKey(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase()
		.replace(/[ßæøœđðłıþ]/g, (ch) => FOLD[ch] ?? ch)
		.replace(/&/g, " and ")
		.replace(/[.'’`ʻ]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}
