/**
 * The Auto Probe send window (spec 002 plan step 2): every case is an
 * instant in, an instant out, so the clock changes are checked against UTC.
 */
import { describe, expect, test } from "bun:test";

import {
	autoProbeSendAt,
	formatLocalTime,
	isIanaTimeZone,
	localDay,
	localDayBounds,
} from "./send-window";

const LONDON = "Europe/London";
const NEW_YORK = "America/New_York";
const at = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();

describe("autoprobe.send-window: autoProbeSendAt", () => {
	test.each([
		// [what, sorted at (UTC), sends at (UTC)]
		[
			"Tue 10:12 sends at 11:12",
			"2026-12-29T10:12:00.000Z",
			"2026-12-29T11:12:00.000Z",
		],
		[
			"Fri 18:30 waits for Mon 08:00",
			"2027-01-08T18:30:00.000Z",
			"2027-01-11T08:00:00.000Z",
		],
		[
			"Sat midday waits for Mon 08:00",
			"2027-01-09T12:00:00.000Z",
			"2027-01-11T08:00:00.000Z",
		],
		[
			"Sun 23:30 waits for Mon 08:00",
			"2027-01-10T23:30:00.000Z",
			"2027-01-11T08:00:00.000Z",
		],
		[
			"Mon 06:30 waits for 08:00 the same day",
			"2027-01-11T06:30:00.000Z",
			"2027-01-11T08:00:00.000Z",
		],
		[
			"Mon 07:00 lands on 08:00 exactly",
			"2027-01-11T07:00:00.000Z",
			"2027-01-11T08:00:00.000Z",
		],
		[
			"17:59 sends at 18:59, inside the window",
			"2027-01-12T17:59:00.000Z",
			"2027-01-12T18:59:00.000Z",
		],
		[
			"18:00 would be 19:00, so it moves to the next day 08:00",
			"2027-01-12T18:00:00.000Z",
			"2027-01-13T08:00:00.000Z",
		],
		[
			"Thu 23:30 moves to Fri 08:00",
			"2027-01-14T23:30:00.000Z",
			"2027-01-15T08:00:00.000Z",
		],
	])("Europe/London, winter: %s", (_what, sorted, sends) => {
		expect(iso(autoProbeSendAt(at(sorted), LONDON))).toBe(sends);
	});

	test("London clocks go forward: Fri 18:30 GMT waits for Mon 08:00 BST (07:00 UTC)", () => {
		// BST starts Sun 2027-03-28 at 01:00 UTC.
		expect(iso(autoProbeSendAt(at("2027-03-26T18:30:00.000Z"), LONDON))).toBe(
			"2027-03-29T07:00:00.000Z",
		);
		// Sorted on the Sunday itself, after the change.
		expect(iso(autoProbeSendAt(at("2027-03-28T09:00:00.000Z"), LONDON))).toBe(
			"2027-03-29T07:00:00.000Z",
		);
	});

	test("London clocks go back: Fri 18:30 BST waits for Mon 08:00 GMT (08:00 UTC)", () => {
		// BST ends Sun 2027-10-31 at 01:00 UTC; Fri 18:30 BST is 17:30 UTC.
		expect(iso(autoProbeSendAt(at("2027-10-29T17:30:00.000Z"), LONDON))).toBe(
			"2027-11-01T08:00:00.000Z",
		);
		// A weekday in BST keeps the hour delay: Tue 10:12 BST (09:12 UTC) to 11:12 BST.
		expect(iso(autoProbeSendAt(at("2027-10-26T09:12:00.000Z"), LONDON))).toBe(
			"2027-10-26T10:12:00.000Z",
		);
		// Mon 06:30 BST waits for 08:00 BST (07:00 UTC).
		expect(iso(autoProbeSendAt(at("2027-10-25T05:30:00.000Z"), LONDON))).toBe(
			"2027-10-25T07:00:00.000Z",
		);
	});

	test("America/New_York: the window is New York's, not London's", () => {
		// Tue 10:12 EST (15:12 UTC) sends at 11:12 EST.
		expect(iso(autoProbeSendAt(at("2026-12-29T15:12:00.000Z"), NEW_YORK))).toBe(
			"2026-12-29T16:12:00.000Z",
		);
		// Fri 18:30 EST (23:30 UTC; already Saturday in London) waits for Mon 08:00 EST.
		expect(iso(autoProbeSendAt(at("2027-01-08T23:30:00.000Z"), NEW_YORK))).toBe(
			"2027-01-11T13:00:00.000Z",
		);
		// 10:12 UTC is 05:12 in New York: inside London's window, before New York's.
		expect(iso(autoProbeSendAt(at("2026-12-29T10:12:00.000Z"), NEW_YORK))).toBe(
			"2026-12-29T13:00:00.000Z",
		);
	});

	test("the answer is never earlier than an hour after sorting", () => {
		const start = Date.parse("2027-03-20T00:00:00.000Z");
		for (let h = 0; h < 24 * 21; h += 1) {
			const sorted = new Date(start + h * 60 * 60 * 1000 + 17 * 60 * 1000);
			const sends = autoProbeSendAt(sorted, LONDON);
			expect(sends.getTime() - sorted.getTime()).toBeGreaterThanOrEqual(
				60 * 60 * 1000,
			);
			const local = formatLocalTime(sends, LONDON);
			expect(local >= "08:00" && local < "19:00").toBe(true);
		}
	});
});

describe("local days", () => {
	test("localDay is the zone's calendar day", () => {
		expect(localDay(at("2026-12-29T23:30:00.000Z"), LONDON)).toBe("2026-12-29");
		expect(localDay(at("2027-06-29T23:30:00.000Z"), LONDON)).toBe("2027-06-30");
		expect(localDay(at("2026-12-30T03:00:00.000Z"), NEW_YORK)).toBe(
			"2026-12-29",
		);
	});

	test("localDayBounds spans 24 hours, 23 on the spring change and 25 on the autumn one", () => {
		const hours = (day: string) => {
			const { start, end } = localDayBounds(day, LONDON);
			return (end.getTime() - start.getTime()) / 3_600_000;
		};
		expect(localDayBounds("2026-12-29", LONDON)).toEqual({
			start: at("2026-12-29T00:00:00.000Z"),
			end: at("2026-12-30T00:00:00.000Z"),
		});
		expect(localDayBounds("2027-06-30", LONDON)).toEqual({
			start: at("2027-06-29T23:00:00.000Z"),
			end: at("2027-06-30T23:00:00.000Z"),
		});
		expect(hours("2027-03-28")).toBe(23);
		expect(hours("2027-10-31")).toBe(25);
		expect(localDayBounds("2026-12-29", NEW_YORK).start).toEqual(
			at("2026-12-29T05:00:00.000Z"),
		);
	});

	test("formatLocalTime is HH:MM in the zone", () => {
		expect(formatLocalTime(at("2027-06-30T07:05:00.000Z"), LONDON)).toBe(
			"08:05",
		);
		expect(formatLocalTime(at("2026-12-29T23:59:00.000Z"), LONDON)).toBe(
			"23:59",
		);
		expect(formatLocalTime(at("2026-12-29T00:00:00.000Z"), LONDON)).toBe(
			"00:00",
		);
	});
});

describe("autoprobe.time-zone: isIanaTimeZone", () => {
	test.each([
		"Europe/London",
		"America/New_York",
		"UTC",
		"Asia/Kolkata",
	])("accepts %s", (tz) => {
		expect(isIanaTimeZone(tz)).toBe(true);
	});

	test.each([
		"",
		"Mars/Olympus",
		"+01:00",
		"Europe/London ",
		"x".repeat(65),
	])("refuses %p", (tz) => {
		expect(isIanaTimeZone(tz)).toBe(false);
	});
});
