/** jobs.sources: changedetection.io diff lines as Roles (legacy tests/test_hn.py cases). */
import { describe, expect, test } from "bun:test";

import {
	diffToRoles,
	extractTitlesFromDiff,
	slugFromHost,
} from "./changedetection";

describe("jobs.sources: diff lines", () => {
	test("jobs.sources: keeps lines of 6+ characters with a space", () => {
		const titles = extractTitlesFromDiff(
			"Senior Backend Engineer\nLondon\nSite Reliability Engineer\n",
		);
		expect(titles).toContain("Senior Backend Engineer");
		expect(titles).toContain("Site Reliability Engineer");
		expect(titles).not.toContain("London");
	});

	test("jobs.sources: drops all-capitals headers and repeats", () => {
		expect(
			extractTitlesFromDiff("CAREERS PAGE\nSenior Backend Engineer\n"),
		).toEqual(["Senior Backend Engineer"]);
		expect(
			extractTitlesFromDiff(
				"Senior Backend Engineer\nSenior Backend Engineer\n",
			),
		).toEqual(["Senior Backend Engineer"]);
	});
});

describe("jobs.sources: diff to Roles", () => {
	test("jobs.sources: the watch title names the company; ids are stable", () => {
		const roles = diffToRoles({
			watch: "abc-123",
			url: "https://careers.anthropic.com/roles",
			title: "Anthropic",
			diffAdded: "Staff Software Engineer\nSenior Research Engineer\n",
		});
		expect(roles).toHaveLength(2);
		expect(roles[0]?.companyName).toBe("Anthropic");
		expect(roles[0]?.applyUrl).toBe("https://careers.anthropic.com/roles");
		const again = diffToRoles({
			watch: "abc-123",
			url: "https://careers.anthropic.com/roles",
			title: "Anthropic",
			diffAdded: "Staff Software Engineer\n",
		});
		expect(again[0]?.externalId).toBe(roles[0]?.externalId ?? "");
	});

	test("jobs.sources: the host names the company when the watch has no title", () => {
		expect(slugFromHost("https://jobs.example.com/")).toBe("example");
		const roles = diffToRoles({
			watch: "xyz",
			url: "https://jobs.example.com/",
			title: null,
			diffAdded: "Senior Platform Engineer\n",
		});
		expect(roles[0]?.companyName).toBe("example");
	});
});
