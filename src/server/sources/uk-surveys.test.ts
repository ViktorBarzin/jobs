/**
 * market.pooled-buckets: the UK survey parser (legacy
 * tests/test_uk_surveys_parser.py), plus a hand-made PDF read through unpdf.
 */
import { describe, expect, test } from "bun:test";

import { surveyTablesFromPdf } from "./survey-pdf.server";
import {
	bucketFor,
	parseAmount,
	rowsFromTables,
	rowsToCompPoints,
	type SurveyRow,
} from "./uk-surveys";

describe("market.pooled-buckets: survey cells (legacy cases)", () => {
	test("market.pooled-buckets: amounts with £ and commas", () => {
		expect(parseAmount("£120,000")).toBe(120000);
		expect(parseAmount("  £ 95,500  ")).toBe(95500);
		expect(parseAmount("N/A")).toBeNull();
		expect(parseAmount("")).toBeNull();
	});

	test("market.pooled-buckets: London and UK buckets", () => {
		expect(bucketFor("London")).toBe("london");
		expect(bucketFor("Greater London")).toBe("london");
		expect(bucketFor("UK")).toBe("remote_uk");
		expect(bucketFor("National")).toBe("remote_uk");
		expect(bucketFor("Manchester")).toBe("manchester");
	});

	test("market.pooled-buckets: tables with percentiles, empty rows skipped", () => {
		const rows = rowsFromTables([
			[
				["Role", "Seniority", "Location", "25%", "50%", "75%"],
				[
					"Backend Engineer",
					"Senior",
					"London",
					"£100,000",
					"£130,000",
					"£160,000",
				],
				[null, null, null, null, null, null],
				["", "", "", "", "", ""],
				[
					"Data Scientist",
					"Mid",
					"Manchester",
					"£60,000",
					"£75,000",
					"£90,000",
				],
			],
		]);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toEqual({
			role: "Backend Engineer",
			seniority: "Senior",
			location: "London",
			p25: 100000,
			p50: 130000,
			p75: 160000,
		});
		expect(rows[1]?.location).toBe("Manchester");
	});

	test("market.pooled-buckets: three Comp Points per row, distinct keys, level from seniority", () => {
		const row: SurveyRow = {
			role: "Backend Engineer",
			seniority: "Senior",
			location: "London",
			p25: 100000,
			p50: 130000,
			p75: 160000,
		};
		const points = rowsToCompPoints([row]);
		expect(points).toHaveLength(3);
		expect(new Set(points.map((p) => p.externalKey)).size).toBe(3);
		expect(points.map((p) => p.base?.min)).toEqual([100000, 130000, 160000]);
		expect(points.every((p) => p.companyName === "Industry Benchmark")).toBe(
			true,
		);
		expect(points.every((p) => p.level === "senior")).toBe(true);
		expect(
			rowsToCompPoints([{ ...row, seniority: "Staff", p25: null, p75: null }]),
		).toMatchObject([{ base: { min: 130000, max: 130000 }, level: "staff" }]);
	});
});

test("market.pooled-buckets: a PDF table read by coordinates", async () => {
	const bytes = new Uint8Array(
		await Bun.file(
			`${import.meta.dir}/__fixtures__/survey-table.pdf`,
		).arrayBuffer(),
	);
	const rows = rowsFromTables(await surveyTablesFromPdf(bytes));
	expect(rows).toEqual([
		{
			role: "Backend Engineer",
			seniority: "Senior",
			location: "London",
			p25: 100000,
			p50: 130000,
			p75: 160000,
		},
		{
			role: "Backend Engineer",
			seniority: "Staff",
			location: "London",
			p25: 150000,
			p50: 180000,
			p75: 210000,
		},
		{
			role: "Data Scientist",
			seniority: "Mid",
			location: "Manchester",
			p25: 60000,
			p50: 75000,
			p75: 90000,
		},
		{
			role: "Platform Engineer",
			seniority: "Principal",
			location: "National",
			p25: null,
			p50: 220000,
			p75: null,
		},
	]);
	const points = rowsToCompPoints(rows);
	expect(points).toHaveLength(10);
	expect(points.at(-1)).toMatchObject({
		level: "principal",
		locationBucket: "remote_uk",
	});
});
