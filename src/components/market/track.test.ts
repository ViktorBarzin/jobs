import { describe, expect, test } from "bun:test";

import { parseThousands, trackScale } from "./track";

describe("trackScale", () => {
	test("fits every value with room at both ends", () => {
		const scale = trackScale([180_000, 380_000]);
		expect(scale.lo).toBeLessThan(180_000);
		expect(scale.hi).toBeGreaterThan(380_000);
		expect(scale.pct(180_000)).toBeGreaterThan(0);
		expect(scale.pct(380_000)).toBeLessThan(100);
		expect(scale.pct(280_000)).toBeCloseTo(50, 5);
	});

	test("one value or none still gives a usable span, never below zero", () => {
		const one = trackScale([100_000]);
		expect(one.hi).toBeGreaterThan(one.lo);
		expect(one.pct(100_000)).toBeCloseTo(50, 5);
		const none = trackScale([]);
		expect(none.lo).toBe(0);
		expect(none.hi).toBeGreaterThan(0);
	});

	test("clamps a value off the scale to the ends", () => {
		const scale = trackScale([100, 200]);
		expect(scale.pct(-1_000)).toBe(0);
		expect(scale.pct(10_000)).toBe(100);
	});
});

describe("parseThousands", () => {
	test.each([
		["260", 260_000],
		[" 182.5 ", 182_500],
		["", null],
		["0", null],
		["-5", null],
		["abc", null],
	])("%p is %p", (text, value) => {
		expect(parseThousands(text)).toBe(value);
	});
});
