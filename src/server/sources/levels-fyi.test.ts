/**
 * market.pooled-buckets: the levels.fyi `.md` parser and its golden tables,
 * ported from job-hunter's tests/test_levels_fyi_parser.py against the real
 * page recorded on 2026-07-19.
 */
import { describe, expect, test } from "bun:test";

import {
	bucketForLevelsLocation,
	parseRoleMdDoc,
	roleMdToCompPoints,
} from "./levels-fyi";

const md = () =>
	Bun.file(
		`${import.meta.dir}/__fixtures__/legacy/levels_fyi_monzo_swe.md`,
	).text();
const SWE = ["software-engineer", "Software Engineer"] as const;

describe("market.pooled-buckets: levels.fyi document", () => {
	test("market.pooled-buckets: header location, currency, median and date", async () => {
		const doc = parseRoleMdDoc(await md());
		expect(doc.declaredLocation).toBe("United Kingdom");
		expect(doc.currency).toBe("GBP");
		expect(doc.aggregateMedian).toBe(98925);
		expect(doc.lastUpdated).toBe("July 19, 2026");
	});

	test("market.pooled-buckets: every level row, no header or separator", async () => {
		expect(parseRoleMdDoc(await md()).levels).toEqual([
			["L1", 44855],
			["L2", 78256],
			["L3", 100525],
			["L4", 134321],
			["L5", 176466],
		]);
	});

	test("market.pooled-buckets: no levels block, and USD when no currency", () => {
		const us = parseRoleMdDoc(
			"**Location:** United States\n**Currency:** USD ($)\n",
		);
		expect(us.levels).toEqual([]);
		expect(us.declaredLocation).toBe("United States");
		const bare = parseRoleMdDoc("no headers here");
		expect(bare.currency).toBe("USD");
		expect(bare.declaredLocation).toBeNull();
	});

	test.each([
		["United Kingdom", "london"],
		["London United Kingdom", "london"],
		["England", "london"],
		["United States", "us"],
		["USA", "us"],
		["Germany", "germany"],
		["Toronto, Canada", "toronto"],
		["", "unspecified"],
		[null, "unspecified"],
	] as const)("market.pooled-buckets: location %p is bucket %p", (declared, bucket) => {
		expect(bucketForLevelsLocation(declared)).toBe(bucket);
	});
});

describe("market.pooled-buckets: levels.fyi Comp Points", () => {
	test("market.pooled-buckets: one per level, keyed company:family:level", async () => {
		const points = roleMdToCompPoints(
			{ slug: "monzo", displayName: "Monzo" },
			parseRoleMdDoc(await md()),
			SWE,
		);
		expect(points).toHaveLength(5);
		expect(points.every((p) => p.currency === "GBP")).toBe(true);
		expect(points.every((p) => p.locationBucket === "london")).toBe(true);
		const l5 = points.find(
			(p) => p.externalKey === "monzo:software-engineer:l5",
		);
		expect(l5?.total).toEqual({ min: 176466, max: 176466 });
		// The level mapper reads "Software Engineer L5" as numeric band 5.
		expect(l5?.level).toBe("senior");
		expect(points.map((p) => p.level)).toEqual([
			"entry",
			"entry",
			"entry",
			"senior",
			"senior",
		]);
	});

	test("market.pooled-buckets: a US page is tagged us in USD", () => {
		const points = roleMdToCompPoints(
			{ slug: "meta", displayName: "Meta" },
			parseRoleMdDoc(
				"**Location:** United States\n**Currency:** USD ($)\n### Levels Breakdown\n| Level | Median Total Compensation |\n| --- | --- |\n| E5 | $465,583 |\n",
			),
			SWE,
		);
		expect(points).toHaveLength(1);
		expect(points[0]).toMatchObject({
			locationBucket: "us",
			currency: "USD",
			total: { min: 465583, max: 465583 },
		});
	});
});
