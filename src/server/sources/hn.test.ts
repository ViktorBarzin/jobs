/**
 * jobs.sources: Hacker News "Who is hiring?". The legacy sample comment
 * (tests/test_hn.py) and the December 2026 thread recorded on 2026-12-26.
 */
import { describe, expect, test } from "bun:test";

import { parseHnComment, parseHnStory, pickHiringStory, stripHtml } from "./hn";

const recorded = (name: string) =>
	Bun.file(`${import.meta.dir}/__fixtures__/http/recorded/${name}`).json();

const SAMPLE = {
	id: 39012345,
	objectID: "39012345",
	author: "acme_eng_lead",
	created_at: "2026-04-01T12:34:56Z",
	text: "AcmeCorp | Senior Backend Engineer | London, UK | REMOTE | £130k-160k GBP<p>We&#x27;re building distributed systems for real-time data.",
};

describe("jobs.sources: HN comment parser (legacy cases)", () => {
	test("jobs.sources: extracts the pipe header", () => {
		expect(parseHnComment(SAMPLE)).toMatchObject({
			externalId: "39012345",
			companyName: "AcmeCorp",
			title: "Senior Backend Engineer",
			location: "London, UK",
			remotePolicy: "remote",
			applyUrl: "https://news.ycombinator.com/item?id=39012345",
		});
	});

	test("jobs.sources: strips HTML and decodes entities", () => {
		const role = parseHnComment(SAMPLE);
		expect(role?.description).not.toContain("<p>");
		expect(role?.description).toContain("We're building");
		expect(stripHtml("a &amp; b&#x2F;c<p>d")).toBe("a & b/c\nd");
	});

	test("jobs.sources: an empty comment is no Role", () => {
		expect(parseHnComment({ id: 1, text: "" })).toBeNull();
		expect(parseHnComment({ id: 1, text: null })).toBeNull();
	});

	test("jobs.sources: a paragraph break ends the header line", () => {
		const role = parseHnComment({
			id: 7,
			text: "Shepherd | ONSITE | San Francisco, CA<p>At Shepherd | we hire",
		});
		expect(role?.location).toBe("San Francisco, CA");
	});
});

describe("jobs.sources: HN header fields in any order", () => {
	test("jobs.sources: Company | Location | Role puts the role in the title", () => {
		expect(
			parseHnComment({
				id: 8,
				text: "Enthought | Tokyo, Japan | Senior Infrastructure Engineer | Salary: ¥10M | Full-time | HYBRID",
			}),
		).toMatchObject({
			title: "Senior Infrastructure Engineer",
			location: "Tokyo, Japan",
			remotePolicy: "hybrid",
		});
	});

	test("jobs.sources: an employment type is never the location and a place is never the title", () => {
		expect(
			parseHnComment({
				id: 9,
				text: "Baton | San Francisco, CA (Hybrid) | Full-Time",
			}),
		).toMatchObject({
			title: "Unknown role",
			location: "San Francisco, CA (Hybrid)",
		});
		expect(
			parseHnComment({
				id: 10,
				text: "Grafana Labs | Senior Fullstack Engineer | Full-time | Remote (US/Canada)",
			}),
		).toMatchObject({
			title: "Senior Fullstack Engineer",
			location: "Remote (US/Canada)",
		});
	});

	test("jobs.sources: the remote policy comes from the header, not the body", () => {
		expect(
			parseHnComment({
				id: 11,
				text: "Dexa | Lead Hardware Engineer | Dayton, OH | ONSITE | Full-time<p>No remote work for this role.",
			})?.remotePolicy,
		).toBe("onsite");
	});
});

describe("jobs.sources: the recorded December 2026 thread", () => {
	test("jobs.sources: the search picks Who is hiring, not Who wants to be hired", async () => {
		expect(pickHiringStory(await recorded("hn-search.json.body"))).toBe(
			"50716606",
		);
	});

	test("jobs.sources: every one of the 225 top-level comments parses", async () => {
		const roles = parseHnStory(await recorded("hn-item-50716606.json.body"));
		expect(roles).toHaveLength(225);
		expect(roles[0]).toMatchObject({
			externalId: "50716612",
			companyName: "Tasig",
			title: "Founding engineer, as an owner",
			location: "REMOTE (US; East Coast time preferred)",
			remotePolicy: "remote",
		});
		expect(roles[1]).toMatchObject({
			companyName: "Shepherd (Series B)",
			location: "San Francisco, CA & New York City, NY",
			remotePolicy: "onsite",
		});
		expect(
			roles.filter((r) =>
				/^(full|part|contract|intern)/i.test(r.location ?? ""),
			),
		).toEqual([]);
		const header = (r: (typeof roles)[number]) =>
			(r.description ?? "").split("\n")[0] ?? "";
		expect(
			roles.filter(
				(r) =>
					/\bonsite\b/i.test(header(r)) &&
					!/\bremote\b/i.test(header(r)) &&
					r.remotePolicy === "remote",
			),
		).toEqual([]);
	});
});
