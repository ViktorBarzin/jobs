/**
 * Location buckets, ported from job-hunter's `location.py` (golden cases in
 * location.test.ts): a raw location becomes `london`, a `remote_*` region,
 * the first city as a slug, or `unspecified`. Pure and client-safe.
 */
const LONDON_MARKERS = [
	"london",
	"greater london",
	"london area",
	"city of london",
] as const;

/**
 * Checked in this order, as the legacy dict was. A string matches anywhere
 * in the location; a RegExp is for short words such as "us" that would
 * match inside other words.
 */
const COUNTRY_TO_BUCKET: ReadonlyArray<readonly [string | RegExp, string]> = [
	["uk", "remote_uk"],
	["united kingdom", "remote_uk"],
	["britain", "remote_uk"],
	["england", "remote_uk"],
	["scotland", "remote_uk"],
	["wales", "remote_uk"],
	["emea", "remote_emea"],
	["europe", "remote_eu"],
	["eu", "remote_eu"],
	["united states", "remote_us"],
	["usa", "remote_us"],
	[/\bus\b/, "remote_us"],
	["americas", "remote_us"],
	["apac", "remote_apac"],
	["india", "remote_apac"],
	["worldwide", "remote_global"],
	["global", "remote_global"],
	["anywhere", "remote_global"],
];

/** The named buckets, for filters and the Profile's target locations. */
export const LOCATION_BUCKETS = [
	{ slug: "london", displayName: "London" },
	{ slug: "remote_uk", displayName: "Remote, UK" },
	{ slug: "remote_eu", displayName: "Remote, EU" },
	{ slug: "remote_emea", displayName: "Remote, EMEA" },
	{ slug: "remote_us", displayName: "Remote, US" },
	{ slug: "remote_apac", displayName: "Remote, APAC" },
	{ slug: "remote_global", displayName: "Remote, anywhere" },
] as const;

export const UNSPECIFIED_LOCATION = "unspecified";

export function locationName(bucket: string): string {
	const named = LOCATION_BUCKETS.find((b) => b.slug === bucket);
	if (named) return named.displayName;
	if (bucket === UNSPECIFIED_LOCATION) return "Not stated";
	return bucket
		.split("-")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

export function locationBucket(
	location: string | null | undefined,
	remotePolicy: string | null = null,
): string {
	if (!location) return UNSPECIFIED_LOCATION;
	const loc = location.toLowerCase().trim();
	if (LONDON_MARKERS.some((marker) => loc.includes(marker))) return "london";
	if (loc.includes("remote") || remotePolicy === "remote") {
		for (const [keyword, bucket] of COUNTRY_TO_BUCKET)
			if (
				typeof keyword === "string" ? loc.includes(keyword) : keyword.test(loc)
			)
				return bucket;
		return "remote_global";
	}
	const head = (loc.split(/[,/]/, 1)[0] ?? "").trim();
	if (!head) return UNSPECIFIED_LOCATION;
	const slug = head.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return slug || UNSPECIFIED_LOCATION;
}
