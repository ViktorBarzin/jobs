/**
 * The code-side rules after extraction (contracts/llm.md, "Extract"),
 * checked on the shared corpus's extract fixtures.
 */
import { describe, expect, test } from "bun:test";

import extractFixtures from "../fakes/__fixtures__/llm/extract.json";
import fitFixtures from "./__fixtures__/llm/fit.json";
import { type ExtractAnswer, extractSchema, normaliseExtract } from "./extract";

function answerFor(mail: string): ExtractAnswer {
	const entry = extractFixtures.entries.find((e) => e.mail === mail);
	if (!entry) throw new Error(`no extract fixture for ${mail}`);
	return extractSchema.parse(entry.answer);
}

describe("triage.extract-fields", () => {
	test("triage.extract-fields: every corpus extract fits the schema", () => {
		for (const entry of extractFixtures.entries)
			expect(() => extractSchema.parse(entry.answer)).not.toThrow();
	});

	test("triage.extract-fields: a stated band is kept split by component with its currency", () => {
		const out = normaliseExtract(answerFor("agency-band-gbp"));
		expect(out).toMatchObject({
			company: "Helix Payments",
			roleTitle: "Senior Platform Engineer",
			level: "senior",
			location: "London",
			remotePolicy: "hybrid",
			stack: ["Go", "Kubernetes"],
		});
		expect(out.pay).toEqual({
			currency: "GBP",
			base: { min: 120000, max: 140000 },
			bonus: null,
			equity: null,
			total: null,
			text: "Base is £120,000 to £140,000 plus a bonus",
		});
	});

	test("triage.extract-fields: a 'k' figure left as thousands becomes the full amount", () => {
		expect(normaliseExtract(answerFor("base-only")).pay?.base).toEqual({
			min: null,
			max: 150000,
		});
	});

	test("triage.extract-fields: a day rate is not yearly pay, so no pay is kept", () => {
		expect(normaliseExtract(answerFor("agency-day-rate")).pay).toBeNull();
	});

	test("triage.extract-fields: a bonus stated as a percent of a known base is computed", () => {
		const pay = normaliseExtract(answerFor("in-house-equity")).pay;
		expect(pay?.bonus).toEqual({ min: 27000, max: 31500 });
		expect(pay?.equity).toEqual({ min: 80000, max: 120000 });
	});

	test("triage.extract-fields: a percent bonus with no base stays empty", () => {
		const answer = answerFor("in-house-equity");
		const out = normaliseExtract({
			...answer,
			pay: { ...answer.pay, base: { min: null, max: null } },
		});
		expect(out.pay?.bonus).toBeNull();
	});

	test("triage.extract-fields: no level from the model falls back to the level mapper on the title", () => {
		const answer = answerFor("agency-band-gbp");
		expect(
			normaliseExtract({ ...answer, level: null, role_title: "Staff Engineer" })
				.level,
		).toBe("staff");
		expect(normaliseExtract(answerFor("in-house-no-band")).level).toBe("mid");
	});

	test("triage.extract-fields: no amount anywhere is no pay", () => {
		expect(normaliseExtract(answerFor("agency-no-band")).pay).toBeNull();
	});

	test("triage.extract-fields: a total-only band keeps only the total", () => {
		const pay = normaliseExtract(answerFor("total-only")).pay;
		expect(pay?.total).toEqual({ min: 260000, max: 320000 });
		expect(pay?.base).toBeNull();
	});
});

describe("fit.label", () => {
	test("fit.label: an answer without fit or fit_reason reads as no Fit", () => {
		const out = normaliseExtract(answerFor("agency-band-gbp"));
		expect(out.fit).toBeNull();
		expect(out.fitReason).toBeNull();
	});

	test("fit.label: every extract answer given with a Brief fits the schema and has a Fit and a reason", () => {
		const withBrief = fitFixtures.entries.filter(
			(e) => e.purpose === "extract" && "contains" in e,
		);
		expect(withBrief.length).toBeGreaterThanOrEqual(20);
		for (const entry of withBrief) {
			const out = normaliseExtract(extractSchema.parse(entry.answer));
			expect(out.fit).not.toBeNull();
			expect(out.fitReason?.length ?? 0).toBeGreaterThan(0);
		}
	});

	test("fit.label: a reason over 200 characters is bad output", () => {
		const answer = answerFor("agency-band-gbp");
		expect(
			extractSchema.safeParse({
				...answer,
				fit: "maybe",
				fit_reason: "x".repeat(201),
			}).success,
		).toBe(false);
	});
});
