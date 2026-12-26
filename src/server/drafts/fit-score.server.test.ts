/**
 * outcome.fit-agrees on the fixture LLM: the 20 labelled mails and Viktor's
 * Brief. No live call; the counted run on the house model is the
 * operator's (fit-score.server.ts).
 */
import { describe, expect, test } from "bun:test";

import { createFixtureLlm } from "../fakes/fixture-llm.server";
import {
	FIT_AGREE_MIN,
	fitCases,
	scoreFit,
	VIKTOR_BRIEF,
} from "./fit-score.server";

function fixtureLlm(
	entries: Parameters<typeof createFixtureLlm>[0]["entries"] = [],
) {
	return createFixtureLlm({ db: null, stateDir: null, entries }).forBackend({
		kind: "house",
		url: "fixture://house",
		token: "fixture",
	});
}

describe("outcome.fit-agrees", () => {
	test("outcome.fit-agrees: 20 mails, each labelled by one rule of Viktor's Brief, all three labels present", async () => {
		const cases = await fitCases();
		expect(cases).toHaveLength(20);
		const labels = new Set(cases.map((c) => c.label));
		expect([...labels].sort()).toEqual(["fit", "maybe", "not_fit"]);
		for (const c of cases) expect(c.rule.length).toBeGreaterThan(10);
	});

	test("outcome.fit-agrees: Fit matches the label on 16 or more of the 20 (fixture LLM)", async () => {
		const llm = createFixtureLlm({ db: null, stateDir: null });
		const bound = llm.forBackend({
			kind: "house",
			url: "fixture://house",
			token: "fixture",
		});
		const score = await scoreFit(bound, await fitCases());
		expect(score.total).toBe(20);
		expect(score.agreed).toBeGreaterThanOrEqual(FIT_AGREE_MIN);
		for (const row of score.rows) expect(row.reason).toBeTruthy();
		// Every request carried the Brief, and never a Floor or pay of the User.
		const calls = llm.calls();
		expect(calls).toHaveLength(20);
		for (const call of calls) {
			expect(call.purpose).toBe("extract");
			expect(call.user).toContain(`<brief>${VIKTOR_BRIEF}</brief>`);
			expect(call.user).toContain("<profile>level: staff;");
			expect(call.user).not.toMatch(/floor|current pay/i);
		}
	});

	test("outcome.fit-agrees: the scorer counts a wrong answer and a bad answer as disagreements", async () => {
		const cases = (await fitCases()).filter((c) =>
			["notfit-crypto-exchange", "maybe-saas-staff-backend"].includes(c.name),
		);
		const wrong = {
			purpose: "extract" as const,
			mail: "notfit-crypto-exchange",
			answer: {
				recruiter_name: null,
				recruiter_kind: "in_house",
				company: "CoinVault",
				role_title: null,
				level: null,
				location: null,
				remote_policy: null,
				stack: [],
				pay: {
					currency: null,
					period: null,
					base: { min: null, max: null },
					bonus: { min: null, max: null },
					equity: { min: null, max: null },
					total: { min: null, max: null },
					text: null,
				},
				summary: "",
				fit: "fit",
				fit_reason: "The email says it is a perfect fit.",
			},
		};
		const bad = {
			purpose: "extract" as const,
			mail: "maybe-saas-staff-backend",
			answer: { nonsense: true },
		};
		const score = await scoreFit(fixtureLlm([wrong, bad]), cases);
		expect(score.agreed).toBe(0);
		expect(
			score.rows.find((r) => r.name === "notfit-crypto-exchange")?.got,
		).toBe("fit");
		expect(
			score.rows.find((r) => r.name === "maybe-saas-staff-backend")?.error,
		).toContain("schema");
	});
});
