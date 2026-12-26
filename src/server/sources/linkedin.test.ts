/** jobs.sources: LinkedIn guest search cards, recorded on 2026-12-26. */
import { expect, test } from "bun:test";

import {
	LINKEDIN_SEARCH_TERMS,
	linkedinSearchUrl,
	parseLinkedinCards,
	parseLinkedinSalary,
} from "./linkedin";

const page = () =>
	Bun.file(
		`${import.meta.dir}/__fixtures__/http/recorded/linkedin-software-engineer.html.body`,
	).text();

test("jobs.sources: the recorded page yields its 10 cards", async () => {
	const roles = parseLinkedinCards(await page());
	expect(roles).toHaveLength(10);
	expect(roles[0]).toEqual({
		externalId: "4391073032",
		companyName: "Upvest",
		title: "Senior Software Engineer (f/m/d)",
		location: "London Area, United Kingdom",
		remotePolicy: null,
		postedAt: new Date("2026-12-26T00:00:00.000Z"),
		applyUrl:
			"https://uk.linkedin.com/jobs/view/senior-software-engineer-f-m-d-at-upvest-4391073032",
		description: null,
		payMin: null,
		payMax: null,
		payCurrency: null,
	});
	expect(roles[1]?.companyName).toBe("JPMorganChase");
});

test("jobs.sources: salary text as a yearly range, hourly pay left out", () => {
	expect(parseLinkedinSalary("£80,000.00 - £100,000.00")).toEqual({
		min: 80000,
		max: 100000,
		currency: "GBP",
	});
	expect(parseLinkedinSalary("$45.00/hr - $60.00/hr")).toBeNull();
	expect(parseLinkedinSalary("")).toBeNull();
});

test("jobs.sources: 4 search terms, first page, London within 50 miles, last 7 days", () => {
	expect(LINKEDIN_SEARCH_TERMS).toHaveLength(4);
	expect(linkedinSearchUrl("software engineer")).toBe(
		"https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=software+engineer&location=London%2C+United+Kingdom&distance=50&f_TPR=r604800&start=0",
	);
});
