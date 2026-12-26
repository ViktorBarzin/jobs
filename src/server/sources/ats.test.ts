/**
 * jobs.sources: the Greenhouse, Lever and Ashby parsers against job-hunter's
 * hand-written fixtures (tests/test_ats.py, ported as written) and the
 * boards recorded on 2026-12-26.
 */
import { describe, expect, test } from "bun:test";

import ashbySnowflake from "./__fixtures__/legacy/ashby_snowflake.json";
import greenhouseMonzo from "./__fixtures__/legacy/greenhouse_monzo.json";
import leverRevolut from "./__fixtures__/legacy/lever_revolut.json";
import {
	boardUrl,
	parseAshby,
	parseAshbyCompensation,
	parseGreenhouse,
	parseLever,
} from "./ats";

const recorded = (name: string) =>
	Bun.file(`${import.meta.dir}/__fixtures__/http/recorded/${name}`).json();

describe("jobs.sources: Greenhouse", () => {
	test("jobs.sources: the legacy fixture yields both Roles with their fields", () => {
		const roles = parseGreenhouse("Monzo", greenhouseMonzo);
		expect(roles).toHaveLength(2);
		const [first, remote] = roles;
		expect(first?.externalId).toBe("4567890");
		expect(first?.title).toBe("Senior Software Engineer - Backend");
		expect(first?.location).toBe("London, UK");
		expect(first?.applyUrl).toBe(
			"https://job-boards.greenhouse.io/monzo/jobs/4567890",
		);
		expect(first?.postedAt?.toISOString()).toBe("2026-04-10T10:30:00.000Z");
		expect(first?.description).toContain("backend engineer");
		expect(remote?.remotePolicy).toBe("remote");
	});

	test("jobs.sources: the recorded Monzo board yields all 63 Roles", async () => {
		const roles = parseGreenhouse(
			"Monzo",
			await recorded("greenhouse-monzo.json.body"),
		);
		expect(roles).toHaveLength(63);
		expect(new Set(roles.map((r) => r.externalId)).size).toBe(63);
		expect(roles.filter((r) => r.location?.includes("London"))).toHaveLength(
			46,
		);
		expect(roles[0]).toMatchObject({
			externalId: "7343996",
			title: "Android Engineer",
			location: "Barcelona",
			applyUrl: "https://job-boards.greenhouse.io/monzo/jobs/7343996",
		});
		expect(roles[0]?.postedAt?.toISOString()).toBe("2025-10-21T12:12:57.000Z");
	});
});

describe("jobs.sources: Lever", () => {
	test("jobs.sources: salary range, missing salary and remote policy", () => {
		const [first, second] = parseLever("Revolut", leverRevolut);
		expect(first).toMatchObject({
			externalId: "abc-123-def",
			title: "Staff Backend Engineer",
			payMin: 120000,
			payMax: 160000,
			payCurrency: "GBP",
		});
		expect(second).toMatchObject({
			payMin: null,
			payMax: null,
			payCurrency: null,
			remotePolicy: "remote",
		});
	});

	test("jobs.sources: createdAt is read as UTC (legacy read local time)", () => {
		const [first] = parseLever("Revolut", leverRevolut);
		expect(first?.postedAt?.toISOString()).toBe("2025-04-17T08:00:00.000Z");
	});
});

describe("jobs.sources: Ashby", () => {
	test("jobs.sources: structured compensation tiers", () => {
		const roles = parseAshby("Snowflake", ashbySnowflake);
		const first = roles.find((r) => r.externalId.startsWith("abcdef12"));
		expect(first).toMatchObject({
			title: "Principal Software Engineer",
			location: "London, United Kingdom",
			payMin: 170000,
			payMax: 220000,
			payCurrency: "GBP",
		});
	});

	test("jobs.sources: the summary string fallback with an en dash", () => {
		const roles = parseAshby("Snowflake", ashbySnowflake);
		const remote = roles.find((r) => r.externalId.startsWith("99998888"));
		expect(remote).toMatchObject({
			title: "Senior SRE",
			payMin: 180000,
			payMax: 250000,
			payCurrency: "USD",
			remotePolicy: "remote",
		});
		expect(
			parseAshbyCompensation({ compensationTierSummary: "$95.5K - $120K" }),
		).toEqual({ min: 95500, max: 120000, currency: "USD" });
		expect(parseAshbyCompensation({})).toEqual({
			min: null,
			max: null,
			currency: null,
		});
	});

	test("jobs.sources: the recorded Replit board yields 31 Roles, 27 with pay", async () => {
		const roles = parseAshby(
			"Replit",
			await recorded("ashby-replit.json.body"),
		);
		expect(roles).toHaveLength(31);
		expect(roles.filter((r) => r.payMin !== null)).toHaveLength(27);
		expect(roles[0]).toMatchObject({
			title: "Senior Software Engineer, Compute Platform",
			location: "Foster City, CA",
			remotePolicy: "remote",
			payMin: 130000,
			payMax: 290000,
			payCurrency: "USD",
		});
	});
});

test("jobs.sources: board URLs are the R7 endpoints", () => {
	expect(boardUrl("greenhouse", "monzo")).toBe(
		"https://boards-api.greenhouse.io/v1/boards/monzo/jobs?content=true",
	);
	expect(boardUrl("lever", "palantir")).toBe(
		"https://api.lever.co/v0/postings/palantir?mode=json",
	);
	expect(boardUrl("ashby", "replit")).toBe(
		"https://api.ashbyhq.com/posting-api/job-board/replit?includeCompensation=true",
	);
});
