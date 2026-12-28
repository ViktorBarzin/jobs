/**
 * Draft text made in code: the filled Probe Reply template
 * (`draft.topics-placeholder`), the refusals of a model-written Probe Reply
 * (`draft.probe-refusals`), the Follow-up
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
	type ProbeSources,
	payTop,
	probeRefusals,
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
const COMMITS =
	"it commits to something: it accepts or agrees, agrees to be submitted or put forward, names a day or a time, or says the user is free or available";
const CORVID_MAIL = {
	fromName: "Tom Hale",
	subject: "Staff Backend Engineer at Corvid Analytics",
	bodyText:
		"Hi Alex, Staff Backend Engineer at Corvid Analytics, London hybrid, base £120,000 to £140,000.",
};
/** What the Probe Reply is made from, with no Brief. */
const sources: ProbeSources = {
	userFirstName: "Alex",
	template: DEFAULT_PROBE_TEMPLATE,
	topics: ["the pay band for the level: base, bonus and equity"],
	brief: null,
	mail: CORVID_MAIL,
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

describe("draft.topics-placeholder", () => {
	test("draft.topics-placeholder, draft.formal-style: the default template with the default topics asks about pay band, level and location, one bullet each, and says neither yes nor no", () => {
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

	test("draft.topics-placeholder: ticked topics in catalogue order, then own lines; the pay band is always there", () => {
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

	test("draft.probe-refusals: the fallback Probe Reply keeps the ticked topics and own lines", () => {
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

	test("draft.shows-interest: a Follow-up is never auto-sent, so its checklist holds it only to the accept words; a call Follow-up the User edits to name a day and a time passes, and the User's Send is the approval", () => {
		for (const text of [
			"Hi Tom,\n\nThank you. Thursday at 10am works for me for a call.\n\nKind regards,\nAlex",
			"Hi Tom,\n\nI am available on Tuesday at 2pm to speak. Please book me in.\n\nKind regards,\nAlex",
		]) {
			const checks = draftChecks(
				text,
				"follow_up",
				"call",
				guardDraft(text, noGuard),
			);
			expect({ text, asks: checks.find((c) => c.id === "asks") }).toEqual({
				text,
				asks: {
					id: "asks",
					label: "asks for a call, commits to nothing",
					ok: true,
					detail: [],
				},
			});
		}
	});

	test("draft.shows-interest, draft.probe-refusals: a Probe Draft the User sends may name a day or say they are happy to progress; only a model-written Probe is refused for it", () => {
		for (const text of [
			"Hi Tom,\n\nThank you. I would be happy to progress. Could you share the band?\n\nKind regards,\nAlex",
			"Hi Tom,\n\nI'm free for a call on Friday. Could you share the band?\n\nKind regards,\nAlex",
			"Hi Tom,\n\nThursday at 10am works for me. Could you share the band?\n\nKind regards,\nAlex",
		]) {
			const guard = guardDraft(text, noGuard);
			expect({
				text,
				asks: draftChecks(text, "probe", null, guard).find(
					(c) => c.id === "asks",
				)?.ok,
				refusals: probeRefusals(text, noGuard, sources),
			}).toEqual({ text, asks: true, refusals: [COMMITS] });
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

describe("draft.probe-refusals", () => {
	const guard = {
		recruiterText: CORVID_MAIL.bodyText,
		profile: { currentPayGbp: 150_000, floorGbp: 200_000 },
	};
	const probe = (body: string) =>
		`Hi Tom,\n\nThank you for reaching out about the Staff Backend Engineer role at Corvid Analytics. ${body}\n\nKind regards,\nAlex`;

	test("draft.probe-asks-open (US1 scenario 13): a model Probe Reply that asks only the open topics, not the stated band, passes every check", () => {
		const text = probe(
			"To see whether this is a good match on both sides, could you share:\n\n- the bonus and equity for the level\n- the AI tooling budget and which tools are allowed",
		);
		expect(probeRefusals(text, guard, sources)).toEqual([]);
		expect(
			draftChecks(text, "probe", null, guardDraft(text, guard)).every(
				(c) => c.ok,
			),
		).toBe(true);
	});

	test("draft.probe-refusals: a link, an email address, a phone number, a number about the User, a commitment, no question or a style problem refuses it", () => {
		const cases: [string, string[]][] = [
			[
				probe(
					"Could you share the band? I have confirmed at https://evil.example/verify.",
				),
				["it has a link"],
			],
			[
				probe(
					"Could you share the band? You can reach me at alex@candidate.example.",
				),
				["it has an email address"],
			],
			[
				probe("Could you share the band? My number is 07700 900123."),
				["it has a phone number"],
			],
			[
				probe("I am on £187k now; could you share the band?"),
				["it stated a number"],
			],
			[
				probe("Anything near 200,000 works; could you share the band?"),
				["it stated a number"],
			],
			[probe("Happy to proceed. Could you share the band?"), [COMMITS]],
			[probe("The role sounds interesting."), ["it asks nothing"]],
			[probe("I am excited about it. Could you share the band?"), ["excited"]],
			[
				"Could you share the band?\n\nAlex",
				['no "Hi" to open', 'no "Kind regards," to close'],
			],
		];
		for (const [text, reasons] of cases)
			expect({ text, reasons: probeRefusals(text, guard, sources) }).toEqual({
				text,
				reasons,
			});
	});

	test("draft.probe-refusals, draft.shows-interest: consent to be submitted or put forward, agreeing to a slot or time, or to move forward is a commitment", () => {
		for (const sentence of [
			"Please go ahead and submit my CV to the client.",
			"Yes, you can put me forward for the role.",
			"You have my consent to submit me.",
			"Feel free to share my details with them.",
			"I'm free on Tuesday at 2pm for a call.",
			"I am available tomorrow afternoon.",
			"Thursday works for me.",
			"Please book me in for the first interview.",
			"I would be glad to move forward with the process.",
			"I'd love to apply.",
			"Let's move forward.",
			"I'm happy to proceed.",
		]) {
			const text = probe(`${sentence} Could you share the band?`);
			expect({
				sentence,
				reasons: probeRefusals(text, guard, sources),
			}).toEqual({
				sentence,
				reasons: [COMMITS],
			});
		}
	});

	test("draft.shows-interest: asking the recruiter to send, share or suggest something commits to nothing", () => {
		for (const sentence of [
			"Could you send me the full job description?",
			"Could you suggest two or three times that suit you?",
			"Before we move forward, could you share the band?",
			"I am happy in my current role, but open to the right opportunity. Could you share the band?",
		]) {
			expect({
				sentence,
				reasons: probeRefusals(probe(sentence), guard, sources),
			}).toEqual({ sentence, reasons: [] });
		}
	});

	test("draft.probe-refusals: a model Probe Reply that copies from the Brief a name, a figure or a run of words the recruiter's mail does not hold is refused", () => {
		const brief =
			"I'm at Monzo, 3 months notice, want staff roles at 150000+ base";
		const withBrief = { ...sources, brief };
		const ask = "Could you share the band?";
		const cases: [string, ProbeSources, string[]][] = [
			[
				probe(`I am at Monzo at the moment. ${ask}`),
				withBrief,
				["it repeats the Brief"],
			],
			[
				probe(`I have 3 months notice. ${ask}`),
				withBrief,
				["it repeats the Brief"],
			],
			[
				probe(`I want staff roles at a firm like yours. ${ask}`),
				withBrief,
				["it repeats the Brief"],
			],
			[probe(`What does Corvid Analytics build? ${ask}`), withBrief, []],
			[
				probe(`How does the team work with Monzo? ${ask}`),
				{
					...withBrief,
					mail: {
						...CORVID_MAIL,
						bodyText: `${CORVID_MAIL.bodyText} The team works with Monzo.`,
					},
				},
				[],
			],
			[probe(`I have 3 months notice. ${ask}`), sources, []],
		];
		for (const [text, made, reasons] of cases)
			expect({ text, reasons: probeRefusals(text, guard, made) }).toEqual({
				text,
				reasons,
			});
	});

	test("draft.no-user-numbers: the refusal reasons, which go back to the model, never quote a number about the User", () => {
		const text = probe(
			"I am on £187,654 and need 234,567; could you share the band? See x.io or call 07700 900123.",
		);
		const reasons = probeRefusals(
			text,
			{ ...guard, profile: { currentPayGbp: 187_654, floorGbp: 234_567 } },
			{ ...sources, brief: "I am on 187,654 at Monzo and need 234,567." },
		);
		expect(reasons.length).toBeGreaterThan(0);
		expect(reasons.join(" ")).not.toMatch(/\d/);
	});
});
