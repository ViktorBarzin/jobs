/**
 * The prefilter, ported from recruiter-responder's tests/test_prefilter.py
 * (same rules, same cases), plus the two Jobs changes: the mailbox's own
 * address, and public mail providers never count as the User's domain.
 */
import { describe, expect, test } from "bun:test";

import {
	type PrefilterOptions,
	prefilter,
	selfDomainsFor,
} from "./prefilter.server";

const OPTIONS: PrefilterOptions = {
	ownAddress: "me@viktorbarzin.me",
	selfDomains: ["viktorbarzin.me"],
	denylist: ["substack.com", "alphasignal.ai", "news.google.com"],
};

function message(
	from: string,
	headers: { listUnsubscribe?: string; autoSubmitted?: string } = {},
) {
	return {
		from: { address: from.toLowerCase(), name: "" },
		headers: {
			listUnsubscribe: headers.listUnsubscribe ?? null,
			autoSubmitted: headers.autoSubmitted ?? null,
			precedence: null,
		},
	};
}

const skip = (
	from: string,
	headers?: { listUnsubscribe?: string; autoSubmitted?: string },
) => prefilter(message(from, headers), OPTIONS);

describe("prefilter", () => {
	test("self domain, its subdomains, any case", () => {
		expect(skip("smoke-test@viktorbarzin.me")).toBe("self_domain");
		expect(skip("prom@alerts.viktorbarzin.me")).toBe("self_domain");
		expect(skip("probe@VIKTORBARZIN.me")).toBe("self_domain");
	});

	test("the mailbox's own address", () => {
		expect(skip("me@viktorbarzin.me")).toBe("own_address");
	});

	test("List-Unsubscribe, mailto or https", () => {
		expect(
			skip("newsletter@some-startup.com", {
				listUnsubscribe: "<mailto:unsub@some-startup.com>",
			}),
		).toBe("list_unsubscribe");
		expect(
			skip("updates@example.com", {
				listUnsubscribe:
					"<https://example.com/u?id=abc>, <mailto:u@example.com>",
			}),
		).toBe("list_unsubscribe");
	});

	test("Auto-Submitted, except `no`", () => {
		expect(
			skip("bounce@mailgun.example", { autoSubmitted: "auto-replied" }),
		).toBe("auto_submitted");
		expect(skip("jane@atlassian.com", { autoSubmitted: "no" })).toBeNull();
	});

	test("no-reply style local parts, anchored", () => {
		for (const address of [
			"noreply@stripe.com",
			"no-reply@stripe.com",
			"do-not-reply@stripe.com",
			"donotreply@stripe.com",
			"mailer-daemon@gmail.com",
			"postmaster@example.com",
			"bounce-abc@notifications.example.com",
			"notifications@github.com",
		])
			expect([address, skip(address)]).toEqual([address, "noreply_pattern"]);
		expect(skip("andrey@gmail.com")).toBeNull();
	});

	test("denylisted domains and their subdomains", () => {
		expect(skip("digest@substack.com")).toBe("denylist_domain");
		expect(skip("ai-monday@news.google.com")).toBe("denylist_domain");
	});

	test("triage.recruiter-detect: a recruiter at a company is not skipped", () => {
		expect(skip("jane.smith@atlassian.com")).toBeNull();
	});

	test("a Gmail User's own domain is not gmail.com, so recruiters on Gmail still reach the classifier", () => {
		expect(selfDomainsFor("alex@gmail.com")).toEqual([]);
		expect(selfDomainsFor("me@viktorbarzin.me")).toEqual(["viktorbarzin.me"]);
		expect(
			prefilter(message("recruiter@gmail.com"), {
				ownAddress: "alex@gmail.com",
				selfDomains: selfDomainsFor("alex@gmail.com"),
				denylist: [],
			}),
		).toBeNull();
	});
});
