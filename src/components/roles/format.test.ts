/** jobs.rank-by-profile: how a Role reads on the Roles screen. */
import { expect, test } from "bun:test";

import { ageText, payText, remoteText, shortDate, sourceName } from "./format";

test("jobs.rank-by-profile: pay as £182k in GBP, the stated currency beside it", () => {
	expect(
		payText({
			min: 182000,
			max: 240000,
			currency: "GBP",
			gbpMin: 182000,
			gbpMax: 240000,
		}),
	).toEqual({ main: "£182k to £240k", stated: null });
	expect(
		payText({
			min: 200000,
			max: 250000,
			currency: "USD",
			gbpMin: 160000,
			gbpMax: 200000,
		}),
	).toEqual({ main: "£160k to £200k", stated: "$200k to $250k" });
	expect(
		payText({
			min: 150000,
			max: null,
			currency: "CHF",
			gbpMin: null,
			gbpMax: null,
		}),
	).toEqual({ main: "from CHF 150k", stated: null });
	expect(payText(null)).toBeNull();
});

test("jobs.sources: Job Sources by name, ages and remote policy", () => {
	expect(sourceName("hn")).toBe("HN Who's Hiring");
	expect(sourceName("linkedin_guest")).toBe("LinkedIn");
	const now = new Date("2026-12-24T12:00:00Z");
	expect(ageText(new Date("2026-12-24T11:52:00Z"), now)).toBe("8m");
	expect(ageText(new Date("2026-12-24T09:00:00Z"), now)).toBe("3h");
	expect(ageText(new Date("2026-12-22T12:00:00Z"), now)).toBe("2d");
	expect(ageText(new Date("2026-11-24T12:00:00Z"), now)).toBe("4w");
	expect(remoteText("onsite")).toBe("On-site");
	expect(remoteText(null)).toBe("Not stated");
	expect(shortDate(new Date("2026-11-15T05:30:00Z"))).toBe("15 Nov");
});
