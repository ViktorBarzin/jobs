/**
 * The numbers guard (contracts/llm.md, `draft.no-user-numbers`,
 * `profile.floor-private`): money the recruiter never stated, and any
 * number near the User's current pay or Floor, are refused.
 */
import { describe, expect, test } from "bun:test";

import { amountOf, guardDraft, styleProblems } from "./guard";

const profile = { currentPayGbp: 150_000, floorGbp: 200_000 };
const recruiterText =
	"Base is £120,000 to £140,000 plus a bonus. Total up to USD 300,000.";

describe("draft.no-user-numbers", () => {
	test("draft.no-user-numbers: amounts are read in every written form", () => {
		expect(amountOf("£150k")).toBe(150_000);
		expect(amountOf("150,000")).toBe(150_000);
		expect(amountOf("$1.2m")).toBe(1_200_000);
		expect(amountOf("USD 300,000")).toBe(300_000);
	});

	test("draft.no-user-numbers: a plain Draft passes", () => {
		const result = guardDraft(
			"Hi Priya,\n\nCould you share the band, the level and the team? Two days a week in the office works.\n\nAlex",
			{ recruiterText, profile },
		);
		expect(result.ok).toBe(true);
	});

	test("draft.no-user-numbers: money the recruiter stated may be repeated", () => {
		expect(
			guardDraft("You mentioned £120k to £140k base and 300,000 in total.", {
				recruiterText,
				profile,
			}).ok,
		).toBe(true);
	});

	test("draft.no-user-numbers: money the recruiter never wrote is refused", () => {
		for (const text of [
			"I want £180k.",
			"about 180k",
			"EUR 90,000",
			"$95,000",
		]) {
			const result = guardDraft(text, { recruiterText, profile });
			expect(result.ok).toBe(false);
			expect(result.unknownMoney.length).toBeGreaterThan(0);
		}
	});

	test("draft.no-user-numbers: a number within 5% of current pay is refused in each form", () => {
		for (const text of ["150000", "150,000", "152k", "£147k"]) {
			const result = guardDraft(`I earn ${text}.`, {
				recruiterText: `${text} is the budget`,
				profile,
			});
			expect(result.ok).toBe(false);
			expect(result.nearCurrentPay).toHaveLength(1);
		}
	});

	test("profile.floor-private: a number within 5% of the Floor is refused even when the recruiter wrote it", () => {
		const result = guardDraft("The £200k you mention works.", {
			recruiterText: "Up to £200k total.",
			profile,
		});
		expect(result.ok).toBe(false);
		expect(result.nearFloor).toEqual(["£200k"]);
	});

	test("profile.floor-private: the word Floor is flagged for the checklist, not refused", () => {
		const result = guardDraft("The office is on the fifth floor.", {
			recruiterText,
			profile,
		});
		expect(result.ok).toBe(true);
		expect(result.floorWord).toBe(true);
	});

	test("draft.no-user-numbers: years, minutes and counts are not pay", () => {
		expect(
			guardDraft("Free for 15 minutes in January 2027 with a team of 8.", {
				recruiterText,
				profile,
			}).ok,
		).toBe(true);
	});

	test("draft.no-user-numbers: with no Profile numbers only unknown money counts", () => {
		expect(
			guardDraft("150,000 people use it.", {
				recruiterText: "150,000 people use it.",
				profile: { currentPayGbp: null, floorGbp: null },
			}).ok,
		).toBe(true);
	});
});

describe("draft.style", () => {
	test("draft.style: banned phrases, placeholders and long text are problems", () => {
		expect(styleProblems("I appreciate you reaching out about this.")).toEqual([
			"I appreciate you reaching out",
		]);
		expect(styleProblems("Hi [Name], thanks.")).toEqual(["[Name]"]);
		expect(styleProblems("word ".repeat(200))).toEqual(["200 words"]);
		expect(styleProblems("Hi Tom,\n\nWorth a call.\n\nAlex")).toEqual([]);
	});
});
