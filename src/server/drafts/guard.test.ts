/**
 * The numbers guard (contracts/llm.md, `draft.no-user-numbers`,
 * `profile.floor-private`): money the recruiter never stated, and any
 * number near the User's current pay or Floor, are refused.
 */
import { describe, expect, test } from "bun:test";

import {
	amountOf,
	contactProblems,
	guardDraft,
	MAX_GENERATED_WORDS,
	MAX_PROBE_WORDS,
	styleProblems,
} from "./guard";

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

describe("draft.formal-style", () => {
	test("draft.formal-style: banned phrases, placeholders, long text, a missing greeting or close and a second thank-you are problems", () => {
		const ok = (body: string) => `Hi Tom,\n\n${body}\n\nKind regards,\nAlex`;
		expect(styleProblems(ok("I am excited about this."))).toEqual(["excited"]);
		expect(styleProblems(ok("Hi [Name], thanks."))).toEqual(["[Name]"]);
		expect(styleProblems(ok("word ".repeat(120).trim()))).toEqual([
			"125 words",
		]);
		expect(styleProblems("Hi Tom,\n\nWorth a call.\n\nAlex")).toEqual([
			'no "Kind regards," to close',
		]);
		expect(
			styleProblems("Tom,\n\nWorth a call.\n\nKind regards,\nAlex"),
		).toEqual(['no "Hi" to open']);
		expect(
			styleProblems(
				ok("Thank you for the details. Thanks again for your time."),
			),
		).toEqual(["2 thank-yous"]);
		expect(
			styleProblems(
				ok(
					"Thank you for getting in touch. The role sounds interesting; could you suggest two or three times for a call?",
				),
			),
		).toEqual([]);
		expect(styleProblems("Hi Tom,\n\nWorth a call.\n\nKind regards,")).toEqual(
			[],
		);
	});
});

describe("draft.probe-refusals", () => {
	test("draft.probe-refusals (US1 scenario 14): a link, an email address or a phone number is a problem, each named once", () => {
		const cases: [string, string[]][] = [
			["Please confirm at https://evil.example/verify first.", ["a link"]],
			["See www.acme.example for more.", ["a link"]],
			["Book a slot at calendly.com/alex-m.", ["a link"]],
			[
				"Write to alex.morgan@candidate.example directly.",
				["an email address"],
			],
			["Call me on +44 20 7946 0958.", ["a phone number"]],
			["My mobile is 07700 900123.", ["a phone number"]],
			["Try (415) 555-0132 after six.", ["a phone number"]],
			[
				"Mail alex@candidate.example or ring +1 415 555 0132, or see https://x.io.",
				["a link", "an email address", "a phone number"],
			],
		];
		for (const [text, problems] of cases)
			expect({ text, problems: contactProblems(text) }).toEqual({
				text,
				problems,
			});
	});

	test("draft.probe-refusals: years, dates, pay ranges and plain prose are not contact details", () => {
		for (const text of [
			"Hi Priya,\n\nCould you share the band for the level, with base, bonus and equity?\n\nKind regards,\nAlex",
			"Is the start in Q1 2027, or after 2027-03-01?",
			"You mentioned £120,000 to £140,000 base and 300,000 in total.",
			"Is it 3 days a week in the office, e.g. Monday to Wednesday?",
		])
			expect({ text, problems: contactProblems(text) }).toEqual({
				text,
				problems: [],
			});
	});

	test("draft.formal-style: a Probe Reply has its own word limit; a Follow-up keeps 120", () => {
		const ok = (body: string) => `Hi Tom,\n\n${body}\n\nKind regards,\nAlex`;
		const long = ok("word ".repeat(150).trim());
		expect(styleProblems(long)).toEqual(["155 words"]);
		expect(styleProblems(long, MAX_PROBE_WORDS)).toEqual([]);
		expect(MAX_PROBE_WORDS).toBeGreaterThan(MAX_GENERATED_WORDS);
		expect(
			styleProblems(
				ok("word ".repeat(MAX_PROBE_WORDS).trim()),
				MAX_PROBE_WORDS,
			),
		).toEqual([`${MAX_PROBE_WORDS + 5} words`]);
	});
});
