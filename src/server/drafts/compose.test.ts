/**
 * Draft text made in code: the Probe Reply from the template
 * (`draft.probe-content`), the Follow-up variant from the Floor
 * (`draft.followup-by-floor`), the fixed fallbacks, and the checklist.
 */
import { describe, expect, test } from "bun:test";

import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import {
	chooseVariant,
	draftChecks,
	fillProbe,
	firstName,
	fixedFollowUp,
	namesSafeToAutoSend,
	payTop,
} from "./compose";
import { guardDraft } from "./guard";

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

describe("draft.probe-content", () => {
	test("draft.probe-content: the default template asks for band, level, location, remote policy and team, and says neither yes nor no", () => {
		const probe = fillProbe(DEFAULT_PROBE_TEMPLATE, names);
		expect(probe).toStartWith("Hi Priya,");
		expect(probe).toContain("Senior Platform Engineer at Helix Payments");
		for (const topic of [
			/band/,
			/base, bonus and equity/,
			/level/,
			/location/,
			/remote/,
			/team/,
		])
			expect(probe).toMatch(topic);
		expect(probe).not.toMatch(
			/\b(yes|no|interested|not interested|decline)\b/i,
		);
		expect(probe).toEndWith("Thanks,\nAlex");
	});

	test("draft.probe-template: missing names get neutral fallbacks and no dangling space", () => {
		const probe = fillProbe(DEFAULT_PROBE_TEMPLATE, {
			recruiterFirstName: null,
			company: null,
			roleTitle: null,
			userFirstName: null,
		});
		expect(probe).toStartWith("Hi there,");
		expect(probe).toContain("the role at the company");
		expect(probe).toEndWith("Thanks,");
	});

	test("firstName takes the first word and refuses an address", () => {
		expect(firstName("priya shah")).toBe("Priya");
		expect(firstName("tom@flint.example")).toBeNull();
		expect(firstName("")).toBeNull();
	});
});

describe("draft.followup-by-floor", () => {
	test("draft.followup-by-floor: top is the total's max, else the sum of the parts' max", () => {
		const range = (min: number | null, max: number | null) => ({ min, max });
		expect(
			payTop({
				currency: "GBP",
				base: range(1, 2),
				bonus: null,
				equity: null,
				total: range(250_000, 300_000),
				text: null,
			}),
		).toBe(300_000);
		expect(
			payTop({
				currency: "GBP",
				base: range(180_000, 210_000),
				bonus: range(27_000, null),
				equity: range(80_000, 120_000),
				total: null,
				text: null,
			}),
		).toBe(210_000 + 27_000 + 120_000);
		expect(payTop(null)).toBeNull();
	});

	test("draft.followup-by-floor: under the Floor declines, at or above asks for a call, no number asks for the band", () => {
		expect(chooseVariant(140_000, true, 200_000)).toBe("decline");
		expect(chooseVariant(200_000, true, 200_000)).toBe("call");
		expect(chooseVariant(300_000, true, 200_000)).toBe("call");
		expect(chooseVariant(null, false, 200_000)).toBe("ask_band");
		expect(chooseVariant(100_000, true, null)).toBe("call");
	});

	test("draft.no-user-numbers: every fixed Follow-up passes the guard and the style rules", () => {
		for (const variant of ["decline", "call", "ask_band"] as const) {
			const text = fixedFollowUp(variant, names);
			expect(guardDraft(text, noGuard).ok).toBe(true);
			expect(text).toStartWith("Hi Priya,");
		}
	});
});

describe("draft checklist", () => {
	test("draft.no-user-numbers: the three checks hold for a clean Probe Reply", () => {
		const probe = fillProbe(DEFAULT_PROBE_TEMPLATE, names);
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

	test("profile.floor-private: a number near the Floor fails the Floor line, a commitment fails the asks line", () => {
		const text =
			"Yes, I'm interested. Anything near 200k works for me; what is the band?";
		const checks = draftChecks(text, "probe", null, guardDraft(text, noGuard));
		expect(checks.find((c) => c.id === "no_floor")?.ok).toBe(false);
		expect(checks.find((c) => c.id === "no_numbers")?.ok).toBe(false);
		expect(checks.find((c) => c.id === "asks")?.ok).toBe(false);
	});

	test("a call Follow-up must ask for a call", () => {
		const text = "Hi Tom,\n\nThanks.\n\nAlex";
		const checks = draftChecks(
			text,
			"follow_up",
			"call",
			guardDraft(text, noGuard),
		);
		expect(checks.find((c) => c.id === "asks")).toMatchObject({
			ok: false,
			label: "asks for a call, commits to nothing",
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
