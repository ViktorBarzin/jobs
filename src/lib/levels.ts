/**
 * The canonical levels and the title-to-level mapper, ported from
 * job-hunter's `level_mapper.py` (golden table in levels.test.ts). Pure and
 * client-safe: the mail, drafts and sources code and the UI all use it.
 */
export const LEVELS = [
	{ slug: "entry", displayName: "Entry", rank: 10 },
	{ slug: "mid", displayName: "Mid", rank: 30 },
	{ slug: "senior", displayName: "Senior", rank: 50 },
	{ slug: "staff", displayName: "Staff", rank: 70 },
	{ slug: "senior_staff", displayName: "Senior Staff", rank: 80 },
	{ slug: "principal", displayName: "Principal", rank: 90 },
	{ slug: "distinguished", displayName: "Distinguished", rank: 100 },
] as const;

export type LevelSlug = (typeof LEVELS)[number]["slug"];

export const LEVEL_SLUGS = LEVELS.map((level) => level.slug) as [
	LevelSlug,
	...LevelSlug[],
];

export function isLevelSlug(value: string): value is LevelSlug {
	return (LEVEL_SLUGS as readonly string[]).includes(value);
}

export function levelRank(slug: LevelSlug): number {
	const level = LEVELS.find((l) => l.slug === slug);
	if (!level) throw new Error(`unknown level ${slug}`);
	return level.rank;
}

export function levelName(slug: string): string {
	return LEVELS.find((l) => l.slug === slug)?.displayName ?? slug;
}

export interface LevelMatch {
	slug: LevelSlug;
	/** 1 for an explicit marker, 0.7 for a numeric band, 0.5 for the default. */
	confidence: number;
}

/** Most specific first; the first that matches wins. */
const RULES: ReadonlyArray<readonly [RegExp, LevelSlug]> = [
	[
		/\b(distinguished|fellow|vp\s+engineer\w*|cto|chief\s+technology)\b/i,
		"distinguished",
	],
	[/\bprincipal\b/i, "principal"],
	[/\b(senior|sr\.?)\s+staff\b/i, "senior_staff"],
	[/\bstaff\b/i, "staff"],
	[/\b(senior|sr\.?|lead)\b/i, "senior"],
	[
		/\b(junior|jr\.?|graduate|intern|apprentice|associate|assistant)\b/i,
		"entry",
	],
];

/** Internal bands such as "IC4" or "E5". */
const NUMERIC_BAND = /\b(?:ic|e|l|m)\s?(\d+)\b/i;
const BAND_CEILINGS: ReadonlyArray<readonly [number, LevelSlug]> = [
	[3, "entry"],
	[5, "senior"],
	[7, "staff"],
	[100, "principal"],
];

/** The level a job title names; `mid` at 0.5 when it names none. */
export function mapLevel(title: string | null | undefined): LevelMatch {
	if (!title) return { slug: "mid", confidence: 0.5 };
	for (const [pattern, slug] of RULES)
		if (pattern.test(title)) return { slug, confidence: 1 };
	const band = NUMERIC_BAND.exec(title);
	if (band?.[1]) {
		const n = Number(band[1]);
		for (const [ceiling, slug] of BAND_CEILINGS)
			if (n <= ceiling) return { slug, confidence: 0.7 };
	}
	return { slug: "mid", confidence: 0.5 };
}
