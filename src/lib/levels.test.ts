/** The golden table of job-hunter's tests/test_level_mapper.py, unchanged. */
import { describe, expect, test } from "bun:test";

import { LEVELS, mapLevel } from "./levels";

describe("mapLevel", () => {
	test.each([
		["Junior Software Engineer", "entry", 1.0],
		["Graduate Engineer", "entry", 1.0],
		["Software Engineer Intern", "entry", 1.0],
		["Associate Product Manager", "entry", 1.0],
		["Senior Software Engineer", "senior", 1.0],
		["Sr. Backend Engineer", "senior", 1.0],
		["Lead Data Engineer", "senior", 1.0],
		["Staff Platform Engineer", "staff", 1.0],
		["Staff Software Engineer, Infra", "staff", 1.0],
		["Senior Staff Software Engineer", "senior_staff", 1.0],
		["Sr Staff Engineer", "senior_staff", 1.0],
		["Principal Engineer", "principal", 1.0],
		["Principal SRE", "principal", 1.0],
		["Distinguished Engineer", "distinguished", 1.0],
		["Engineering Fellow", "distinguished", 1.0],
		["VP Engineering Security", "distinguished", 1.0],
		["Chief Technology Officer", "distinguished", 1.0],
		["Software Engineer", "mid", 0.5],
		["Backend Engineer", "mid", 0.5],
		["", "mid", 0.5],
	])("%p is %p (explicit markers)", (title, slug, minConfidence) => {
		const match = mapLevel(title);
		expect<string>(match.slug).toBe(slug);
		expect(match.confidence).toBeGreaterThanOrEqual(minConfidence);
	});

	test.each([
		["IC2 Software Engineer", "entry"],
		["IC4 Engineer", "senior"],
		["IC5 Backend", "senior"],
		["IC7 Platform", "staff"],
		["IC8 Applied Researcher", "principal"],
		["E6 Infrastructure", "staff"],
	])("%p is %p (numeric bands)", (title, slug) => {
		expect<{ slug: string; confidence: number }>(mapLevel(title)).toEqual({
			slug,
			confidence: 0.7,
		});
	});

	test("the canonical levels are ordered by rank", () => {
		const ranks = LEVELS.map((l) => l.rank);
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
		expect(new Set(LEVELS.map((l) => l.slug))).toEqual(
			new Set([
				"entry",
				"mid",
				"senior",
				"staff",
				"senior_staff",
				"principal",
				"distinguished",
			]),
		);
	});
});
