/**
 * "The same company and role", judged before extraction (edge case: a
 * recruiter mails twice about the same role).
 */
import { describe, expect, test } from "bun:test";

import { baseSubject, sameRole } from "./threading.server";

const thread = {
	companyName: "Tessellate",
	roleTitle: "Senior Backend Engineer",
	subject: "Senior Backend Engineer at Tessellate",
};

describe("threading", () => {
	test("reply, forward and follow-up prefixes come off the subject", () => {
		expect(baseSubject("Re: RE: Fwd: Senior SRE at Wise")).toBe(
			"Senior SRE at Wise",
		);
		expect(
			baseSubject("Following up: Senior Backend Engineer at Tessellate"),
		).toBe("Senior Backend Engineer at Tessellate");
	});

	test("an extracted thread matches a message naming both its company and its role", () => {
		expect(
			sameRole(thread, {
				subject: "Quick one",
				text: "Tessellate are moving fast on the Senior Backend Engineer role.",
			}),
		).toBe(true);
		expect(
			sameRole(thread, {
				subject: "Another role",
				text: "Tessellate also needs a Staff Frontend Engineer.",
			}),
		).toBe(false);
		// Whole words only: "Senior Backend Engineering Manager" is another role.
		expect(
			sameRole(
				{ ...thread, roleTitle: "Backend Engineer" },
				{ subject: "", text: "Tessellate: Backend Engineering Manager" },
			),
		).toBe(false);
	});

	test("a thread not extracted yet matches on its subject", () => {
		const pending = { ...thread, companyName: null, roleTitle: null };
		expect(
			sameRole(pending, {
				subject: "Following up: Senior Backend Engineer at Tessellate",
				text: "",
			}),
		).toBe(true);
		expect(sameRole(pending, { subject: "Hello", text: "" })).toBe(false);
	});
});
