import { describe, expect, test } from "bun:test";

import {
	formatMoney,
	formatRange,
	hasAmount,
	payHeadline,
	type StatedPay,
} from "./pay";

const none = { min: null, max: null };

describe("money", () => {
	test.each([
		[182_000, "GBP", "£182k"],
		[182_499, "GBP", "£182k"],
		[95_000, "USD", "$95k"],
		[120_000, "EUR", "€120k"],
		[95_000, "CHF", "CHF 95k"],
		[1_200_000, "GBP", "£1.2m"],
		[950, "GBP", "£950"],
	])("%p %p is %p", (amount, currency, shown) => {
		expect(formatMoney(amount, currency)).toBe(shown);
	});

	test("ranges", () => {
		expect(formatRange({ min: 120_000, max: 140_000 })).toBe("£120k to £140k");
		expect(formatRange({ min: 120_000, max: null })).toBe("from £120k");
		expect(formatRange({ min: null, max: 140_000 }, "USD")).toBe("up to $140k");
		expect(formatRange(none)).toBeNull();
		expect(formatRange(null)).toBeNull();
	});

	test("headline prefers the total, then the base", () => {
		const pay: StatedPay = {
			currency: "GBP",
			base: { min: 120_000, max: 140_000 },
			bonus: null,
			equity: null,
			total: null,
			text: "£120-140k base",
		};
		expect(payHeadline(pay)).toBe("£120k to £140k base");
		expect(payHeadline({ ...pay, total: { min: 250_000, max: 300_000 } })).toBe(
			"£250k to £300k total",
		);
		expect(hasAmount(pay)).toBe(true);
		expect(hasAmount({ ...pay, base: none })).toBe(false);
		expect(payHeadline(null)).toBeNull();
	});
});
