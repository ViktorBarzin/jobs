import { describe, expect, test } from "bun:test";

import {
	addressForSource,
	isRecruiterVerdict,
	levelFromSeniority,
	recruiterKind,
	remotePolicyOf,
	stackOf,
	threadFields,
} from "./verdict";

describe("legacy verdicts (migrate.recruiter-threads)", () => {
	test("migrate.recruiter-threads: is_recruiter as a boolean or the string the old model wrote", () => {
		expect(isRecruiterVerdict({ is_recruiter: true })).toBe(true);
		expect(isRecruiterVerdict({ is_recruiter: "true" })).toBe(true);
		expect(isRecruiterVerdict({ is_recruiter: false })).toBe(false);
		expect(isRecruiterVerdict({ prefiltered: "self_domain" })).toBe(false);
		expect(isRecruiterVerdict("not an object")).toBe(false);
	});

	test("migrate.recruiter-threads: role_seniority to a canonical level", () => {
		expect(levelFromSeniority("junior")).toBe("entry");
		expect(levelFromSeniority("Senior")).toBe("senior");
		expect(levelFromSeniority("senior staff")).toBe("senior_staff");
		expect(levelFromSeniority("Principal Engineer")).toBe("principal");
		expect(levelFromSeniority("unclear")).toBeNull();
		expect(levelFromSeniority(null)).toBeNull();
	});

	test("migrate.recruiter-threads: recruiter type, remote policy and stack", () => {
		expect(recruiterKind("in-house")).toBe("in_house");
		expect(recruiterKind("agency")).toBe("agency");
		expect(recruiterKind("linkedin_inmail")).toBe("agency");
		expect(recruiterKind(null)).toBe("agency");
		expect(remotePolicyOf("London, hybrid 2 days")).toBe("hybrid");
		expect(remotePolicyOf("Remote (UK)")).toBe("remote");
		expect(remotePolicyOf("On-site, Manchester")).toBe("onsite");
		expect(remotePolicyOf("London")).toBeNull();
		expect(stackOf("Go, Kubernetes / Terraform & go")).toEqual([
			"Go",
			"Kubernetes",
			"Terraform",
		]);
		expect(stackOf(["Rust", 7])).toEqual(["Rust", "7"]);
		expect(stackOf(null)).toEqual([]);
	});

	test("migrate.recruiter-threads: salary_hint is kept as text, no amounts derived", () => {
		const fields = threadFields({
			is_recruiter: true,
			salary_hint: "  £120k-£140k base  ",
			tech_stack: 42,
		});
		expect(fields.statedPay).toEqual({
			currency: null,
			base: null,
			bonus: null,
			equity: null,
			total: null,
			text: "£120k-£140k base",
		});
		expect(fields.stack).toEqual([]);
	});

	test("migrate.recruiter-threads: mailbox_source to the Admin's address", () => {
		expect(addressForSource("me")).toBe("me@viktorbarzin.me");
		expect(addressForSource("spam")).toBe("spam@viktorbarzin.me");
		expect(addressForSource("backtest:uid=42")).toBe("vbarzin@gmail.com");
		expect(addressForSource("other")).toBeNull();
	});
});
