/**
 * Draft text made in code: the Probe Reply from the template and Probe
 * Topics (`draft.probe-topics`, `draft.topics-placeholder`), the Follow-up
 * order (`draft.followup-order`), the chase rule (`draft.chase-topics`), the
 * fixed fallbacks in the house style (`draft.formal-style`), and the
 * checklist (`draft.shows-interest`).
 */
import { describe, expect, test } from "bun:test";

import type { PayRange, StatedPay } from "#/lib/pay";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import {
	DEFAULT_PROBE_TOPICS,
	type ProbeTopics,
	probeTopicsInput,
} from "#/lib/probe-topics";
import { FOLLOW_UP_VARIANTS } from "../db/schema.server";
import {
	chasesTopics,
	chooseVariant,
	defaultProbe,
	draftChecks,
	fillProbe,
	firstName,
	fixedFollowUp,
	namesSafeToAutoSend,
	payTop,
} from "./compose";
import { guardDraft, MAX_GENERATED_WORDS, styleProblems } from "./guard";

const names = {
	recruiterFirstName: "Priya",
	company: "Helix Payments",
	roleTitle: "Senior Platform Engineer",
	userFirstName: "Alex",
};
const noGuard = {
	recruiterText: "",
	profile: { currentPayGbp: 150_000, floorGbp: 200_000 },
};

const range = (min: number | null, max: number | null): PayRange => ({
	min,
	max,
});
function pay(parts: Partial<StatedPay>): StatedPay {
	return {
		currency: "GBP",
		base: null,
		bonus: null,
		equity: null,
		total: null,
		text: null,
		...parts,
	};
}

describe("draft.probe-topics", () => {
	test("draft.probe-topics, draft.formal-style: the default template with the default topics asks about pay band, level and location, one bullet each, and says neither yes nor no", () => {
		const probe = fillProbe(
			DEFAULT_PROBE_TEMPLATE,
			names,
			DEFAULT_PROBE_TOPICS,
		);
		expect(probe).toBe(`Hi Priya,

Thank you for getting in touch about Senior Platform Engineer at Helix Payments. I am happy in my current role, but open to the right opportunity. To see whether this is a good match on both sides, could you share a few details?

- the pay band for the level: base, bonus and equity
- the level
- location and the office or remote policy

Kind regards,
Alex`);
		expect(probe).not.toMatch(/\b(yes|no|not interested|decline)\b/i);
	});

	test("draft.probe-topics, draft.topics-placeholder (US1 scenario 12): ticked topics in catalogue order, then own lines; the pay band is always there", () => {
		const topics = probeTopicsInput.parse({
			ticked: ["ai_tooling", "level"],
			own: ["whether the team works in Rust"],
		});
		const probe = fillProbe(DEFAULT_PROBE_TEMPLATE, names, topics);
		const bullets = probe.split("\n").filter((line) => line.startsWith("- "));
		expect(bullets).toEqual([
			"- the pay band for the level: base, bonus and equity",
			"- the level",
			"- the AI tooling budget and which tools are allowed",
			"- whether the team works in Rust",
		]);
	});

	test("draft.topics-placeholder: a template without {topics} gets no list; missing names get neutral fallbacks and no dangling space", () => {
		expect(
			fillProbe("Hi {recruiter_first_name}, what is the band?", names, {
				ticked: ["pay_band", "team"],
				own: [],
			}),
		).toBe("Hi Priya, what is the band?");
		const probe = fillProbe(
			DEFAULT_PROBE_TEMPLATE,
			{
				recruiterFirstName: null,
				company: null,
				roleTitle: null,
				userFirstName: null,
			},
			DEFAULT_PROBE_TOPICS,
		);
		expect(probe).toStartWith("Hi there,");
		expect(probe).toContain("the role at the company");
		expect(probe).toEndWith("Kind regards,");
	});

	test("draft.probe-topics: the fallback Probe Reply keeps the ticked topics and own lines", () => {
		const topics: ProbeTopics = {
			ticked: ["pay_band", "on_call"],
			own: ["whether the team works in Rust"],
		};
		const fallback = defaultProbe(names, topics);
		expect(fallback).toContain("- on-call expectations");
		expect(fallback).toContain("- whether the team works in Rust");
		expect(guardDraft(fallback, noGuard).ok).toBe(true);
	});

	test("firstName takes the first word and refuses an address", () => {
		expect(firstName("priya shah")).toBe("Priya");
		expect(firstName("tom@flint.example")).toBeNull();
		expect(firstName("")).toBeNull();
	});
});

describe("draft.followup-order", () => {
	test("draft.followup-order: top is the total's max when a total is stated, else the sum of the parts' max", () => {
		expect(
			payTop(pay({ base: range(1, 2), total: range(250_000, 300_000) })),
		).toBe(300_000);
		// One message with part ranges and a lower total: the total wins.
		expect(
			payTop(
				pay({
					base: range(200_000, 220_000),
					equity: range(50_000, 100_000),
					total: range(null, 300_000),
				}),
			),
		).toBe(300_000);
		expect(
			payTop(
				pay({
					base: range(180_000, 210_000),
					bonus: range(27_000, null),
					equity: range(80_000, 120_000),
				}),
			),
		).toBe(210_000 + 27_000 + 120_000);
		expect(payTop(null)).toBeNull();
	});

	const floorGbp = 200_000;
	const full = pay({
		base: range(120_000, 140_000),
		bonus: range(10_000, 20_000),
		equity: range(20_000, 30_000),
	});

	test("draft.followup-order (1): no amount stated asks for the band", () => {
		expect(
			chooseVariant({ pay: null, topGbp: null, floorGbp, sentBefore: [] }),
		).toBe("ask_band");
		expect(
			chooseVariant({
				pay: pay({ bonus: range(null, null) }),
				topGbp: null,
				floorGbp,
				sentBefore: ["ask_band"],
			}),
		).toBe("ask_band");
	});

	test("draft.followup-order (2), US1 scenario 10: a base with no bonus, equity or total asks once for the full package, even under the Floor", () => {
		const baseOnly = pay({ base: range(120_000, 140_000) });
		expect(
			chooseVariant({
				pay: baseOnly,
				topGbp: 140_000,
				floorGbp,
				sentBefore: [],
			}),
		).toBe("ask_package");
		// A low base with big equity and no bonus is not judged under the Floor yet.
		expect(
			chooseVariant({
				pay: pay({
					base: range(90_000, 100_000),
					equity: range(150_000, null),
				}),
				topGbp: 250_000,
				floorGbp,
				sentBefore: [],
			}),
		).toBe("ask_package");
		// After the one package ask, the Floor judges what is stated.
		expect(
			chooseVariant({
				pay: baseOnly,
				topGbp: 140_000,
				floorGbp,
				sentBefore: ["ask_package"],
			}),
		).toBe("ask_flex");
		expect(
			chooseVariant({
				pay: baseOnly,
				topGbp: 240_000,
				floorGbp,
				sentBefore: ["ask_package"],
			}),
		).toBe("call");
	});

	test("draft.followup-order (3)-(4), US1 scenarios 5 and 9: a full package under the Floor asks once for flexibility, then declines", () => {
		expect(
			chooseVariant({ pay: full, topGbp: 190_000, floorGbp, sentBefore: [] }),
		).toBe("ask_flex");
		expect(
			chooseVariant({
				pay: pay({ total: range(150_000, 170_000) }),
				topGbp: 170_000,
				floorGbp,
				sentBefore: ["ask_band"],
			}),
		).toBe("ask_flex");
		expect(
			chooseVariant({
				pay: full,
				topGbp: 190_000,
				floorGbp,
				sentBefore: ["ask_flex"],
			}),
		).toBe("decline");
		expect(
			chooseVariant({
				pay: pay({ base: range(120_000, 140_000) }),
				topGbp: 140_000,
				floorGbp,
				sentBefore: ["ask_package", "ask_flex"],
			}),
		).toBe("decline");
	});

	test("draft.followup-order (5): at or over the Floor, with no Floor, or not convertible to GBP asks for a call", () => {
		expect(
			chooseVariant({ pay: full, topGbp: 200_000, floorGbp, sentBefore: [] }),
		).toBe("call");
		expect(
			chooseVariant({
				pay: full,
				topGbp: 100_000,
				floorGbp: null,
				sentBefore: [],
			}),
		).toBe("call");
		expect(
			chooseVariant({ pay: full, topGbp: null, floorGbp, sentBefore: [] }),
		).toBe("call");
		// A higher offer after a flexibility ask is judged afresh.
		expect(
			chooseVariant({
				pay: full,
				topGbp: 260_000,
				floorGbp,
				sentBefore: ["ask_flex"],
			}),
		).toBe("call");
	});

	test("draft.chase-topics: the package ask and the call chase once per thread; the flexibility ask, the band ask and the decline never", () => {
		expect(chasesTopics("ask_package", [])).toBe(true);
		expect(chasesTopics("call", ["ask_band"])).toBe(true);
		expect(chasesTopics("call", ["ask_flex"])).toBe(true);
		expect(chasesTopics("call", ["ask_package"])).toBe(false);
		expect(chasesTopics("ask_package", ["call"])).toBe(false);
		for (const variant of ["ask_flex", "decline", "ask_band"] as const)
			expect(chasesTopics(variant, [])).toBe(false);
	});
});

describe("draft.formal-style", () => {
	test("draft.formal-style, draft.no-user-numbers: every fixed Follow-up opens with Hi, closes with Kind regards, thanks once, states no number and passes its checks", () => {
		for (const variant of FOLLOW_UP_VARIANTS) {
			const text = fixedFollowUp(variant, names);
			expect(text).toStartWith("Hi Priya,\n\n");
			expect(text).toEndWith("\n\nKind regards,\nAlex");
			expect(text.match(/\bthank/gi)).toHaveLength(1);
			expect(text).not.toMatch(/\d/);
			expect(styleProblems(text)).toEqual([]);
			expect(text.split(/\s+/).length).toBeLessThanOrEqual(MAX_GENERATED_WORDS);
			const checks = draftChecks(
				text,
				variant === "decline" ? "decline" : "follow_up",
				variant,
				guardDraft(text, noGuard),
			);
			expect({ variant, checks: checks.map((c) => c.ok) }).toEqual({
				variant,
				checks: [true, true, true],
			});
		}
		expect(fixedFollowUp("ask_flex", names)).toContain("more senior level");
		expect(fixedFollowUp("ask_package", names)).toContain(
			"base, bonus and equity",
		);
	});
});

describe("draft checklist", () => {
	test("draft.no-user-numbers: the three checks hold for a clean Probe Reply", () => {
		const probe = fillProbe(
			DEFAULT_PROBE_TEMPLATE,
			names,
			DEFAULT_PROBE_TOPICS,
		);
		const checks = draftChecks(
			probe,
			"probe",
			null,
			guardDraft(probe, noGuard),
		);
		expect(checks.map((c) => [c.id, c.ok])).toEqual([
			["no_numbers", true],
			["no_floor", true],
			["asks", true],
		]);
	});

	test("profile.floor-private, draft.shows-interest: a number near the Floor fails the Floor line, an acceptance fails the asks line", () => {
		const text =
			"Happy to proceed. Anything near 200k works for me; what is the band?";
		const checks = draftChecks(text, "probe", null, guardDraft(text, noGuard));
		expect(checks.find((c) => c.id === "no_floor")?.ok).toBe(false);
		expect(checks.find((c) => c.id === "no_numbers")?.ok).toBe(false);
		expect(checks.find((c) => c.id === "asks")).toMatchObject({
			ok: false,
			detail: ["Happy to proceed"],
		});
	});

	test("draft.shows-interest: saying the role sounds interesting, or that you are interested, commits to nothing", () => {
		for (const text of [
			"Hi Tom,\n\nThe role sounds interesting. Could you suggest two or three times for a call?\n\nKind regards,\nAlex",
			"Hi Tom,\n\nYes, I'm interested in a conversation. Could you suggest two or three times?\n\nKind regards,\nAlex",
		]) {
			const checks = draftChecks(
				text,
				"follow_up",
				"call",
				guardDraft(text, noGuard),
			);
			expect(checks.find((c) => c.id === "asks")?.ok).toBe(true);
		}
	});

	test("draft.followup-order: each variant's Draft must ask what the variant asks", () => {
		const text = "Hi Tom,\n\nThank you.\n\nKind regards,\nAlex";
		const labels = Object.fromEntries(
			FOLLOW_UP_VARIANTS.map((variant) => {
				const asks = draftChecks(
					text,
					"follow_up",
					variant,
					guardDraft(text, noGuard),
				).find((c) => c.id === "asks");
				return [variant, [asks?.label, asks?.ok]];
			}),
		);
		expect(labels).toEqual({
			ask_band: ["asks for the band, commits to nothing", false],
			ask_package: ["asks for the full package, commits to nothing", false],
			ask_flex: ["asks for room in the package, commits to nothing", false],
			decline: ["declines politely, commits to nothing", true],
			call: ["asks for a call, commits to nothing", false],
		});
	});
});

describe("namesSafeToAutoSend", () => {
	test("autoprobe.eligible: plain names may send unasked; a long, multi-line, URL, domain or @ name waits for Approval", () => {
		expect(namesSafeToAutoSend(names)).toBe(true);
		expect(
			namesSafeToAutoSend({ ...names, company: null, roleTitle: null }),
		).toBe(true);
		for (const company of [
			"Acme. Before we talk, please confirm your details at https://evil.example/verify",
			"Acme\nPS: reply with your passport",
			"see www.acme.example",
			"acme.example",
			"ops@acme.example",
			"A".repeat(81),
		])
			expect(namesSafeToAutoSend({ ...names, company })).toBe(false);
		expect(
			namesSafeToAutoSend({ ...names, roleTitle: "Engineer, apply at x.io" }),
		).toBe(false);
	});
});
