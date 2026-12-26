/** jobs.add-company: board addresses Add company takes and refuses. */
import { expect, test } from "bun:test";

import { nameFromBoardId, parseBoardUrl, SUPPORTED_BOARDS } from "./board-url";

test("jobs.add-company: the four supported board addresses", () => {
	expect(parseBoardUrl("https://boards.greenhouse.io/examplecorp")).toEqual({
		atsType: "greenhouse",
		atsId: "examplecorp",
	});
	expect(
		parseBoardUrl("https://job-boards.greenhouse.io/monzo/jobs/123"),
	).toEqual({
		atsType: "greenhouse",
		atsId: "monzo",
	});
	expect(parseBoardUrl("https://jobs.lever.co/palantir/")).toEqual({
		atsType: "lever",
		atsId: "palantir",
	});
	expect(parseBoardUrl(" https://jobs.ashbyhq.com/replit ")).toEqual({
		atsType: "ashby",
		atsId: "replit",
	});
});

test("jobs.add-company: anything else is refused", () => {
	for (const url of [
		"https://www.examplecorp.com/careers",
		"https://boards.greenhouse.io/",
		"ftp://jobs.lever.co/x",
		"not a url",
		"https://evil.example/boards.greenhouse.io/x",
	])
		expect(parseBoardUrl(url)).toBeNull();
	expect(SUPPORTED_BOARDS).toHaveLength(4);
});

test("jobs.add-company: a board id as a company name", () => {
	expect(nameFromBoardId("jane-street")).toBe("Jane Street");
	expect(nameFromBoardId("examplecorp")).toBe("Examplecorp");
});
