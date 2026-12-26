/**
 * jobs.dedupe: the dedup key matches job-hunter's byte for byte. The legacy
 * tests (tests/test_dedup.py) are ported as written, and the golden table
 * (__fixtures__/dedup-golden.json) holds CPython's own output for Unicode,
 * whitespace and newline edge cases.
 */
import { describe, expect, test } from "bun:test";

import golden from "./__fixtures__/dedup-golden.json";
import {
	makeDedupKey,
	normaliseCompanySlug,
	normaliseLocation,
	normaliseTitle,
} from "./dedup";

type GoldenRow =
	| { kind: "title"; input: string; out: string }
	| { kind: "location"; input: string | null; out: string }
	| { kind: "company"; input: string; out: string }
	| { kind: "key"; input: [string, string, string | null]; out: string };

const rows = golden.rows as GoldenRow[];

describe("jobs.dedupe: legacy tests/test_dedup.py", () => {
	test("normalise_title", () => {
		expect(normaliseTitle("Senior Software Engineer")).toBe(
			"software engineer",
		);
		expect(normaliseTitle("Staff Site Reliability Engineer")).toBe(
			"site reliability engineer",
		);
		expect(normaliseTitle("Senior Staff Engineer")).toBe("engineer");
		expect(normaliseTitle("Software Engineer (Remote)")).toBe(
			"software engineer",
		);
		expect(normaliseTitle("Software Engineer, London")).toBe(
			"software engineer",
		);
		expect(normaliseTitle("SOFTWARE ENGINEER")).toBe("software engineer");
		expect(normaliseTitle("  Senior   Engineer  ")).toBe("engineer");
	});

	test("normalise_location", () => {
		expect(normaliseLocation(null)).toBe("");
		expect(normaliseLocation("London, UK")).toBe("london");
		expect(normaliseLocation("London, England, United Kingdom")).toBe("london");
		expect(normaliseLocation("Greater London")).toBe("london");
		expect(normaliseLocation("London Area, United Kingdom")).toBe("london");
		expect(normaliseLocation("Berlin, Germany")).toBe("berlin");
		expect(normaliseLocation("Remote")).toBe("remote");
	});

	test("normalise_company_slug", () => {
		expect(normaliseCompanySlug("Meta-Platforms")).toBe("meta-platforms");
		expect(normaliseCompanySlug("Stripe, Inc.")).toBe("stripe-inc");
		expect(normaliseCompanySlug("Anthropic")).toBe("anthropic");
	});

	test("make_dedup_key", () => {
		expect(
			makeDedupKey("monzo", "Senior Software Engineer", "London, UK"),
		).toBe(makeDedupKey("monzo", "Software Engineer", "London"));
		expect(makeDedupKey("monzo", "Software Engineer", "London")).not.toBe(
			makeDedupKey("monzo", "Product Manager", "London"),
		);
		expect(makeDedupKey("monzo", "Software Engineer", "London")).not.toBe(
			makeDedupKey("revolut", "Software Engineer", "London"),
		);
		const key = makeDedupKey("stripe", "Backend Engineer", "London");
		expect(key).toBe(makeDedupKey("stripe", "Backend Engineer", "London"));
		expect(key).toHaveLength(16);
	});
});

describe("jobs.dedupe: golden table computed by CPython", () => {
	test(`all ${rows.length} rows match byte for byte`, () => {
		const mismatches: string[] = [];
		for (const row of rows) {
			let got: string;
			if (row.kind === "title") got = normaliseTitle(row.input);
			else if (row.kind === "location") got = normaliseLocation(row.input);
			else if (row.kind === "company") got = normaliseCompanySlug(row.input);
			else got = makeDedupKey(...row.input);
			if (got !== row.out)
				mismatches.push(
					`${row.kind} ${JSON.stringify(row.input)}: want ${JSON.stringify(row.out)}, got ${JSON.stringify(got)}`,
				);
		}
		expect(mismatches).toEqual([]);
		expect(rows.length).toBeGreaterThan(300);
	});
});
