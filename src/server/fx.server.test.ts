/** `market.fx-gbp`: the rate on or before the date, up to 7 days back; missing is null, never 1. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { fxRates } from "./db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "./fakes/test-database.server";
import { gbpRate, toGbp } from "./fx.server";

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("fx_test");
	await database.db.insert(fxRates).values([
		{ date: "2026-03-02", currency: "USD", gbpRate: 0.79 },
		{ date: "2026-03-05", currency: "USD", gbpRate: 0.8 },
		{ date: "2026-03-02", currency: "EUR", gbpRate: 0.85 },
	]);
});
afterAll(async () => {
	await database?.drop();
});

describe.skipIf(!testAdminUrl)("GBP conversion", () => {
	test("uses the rate of the date itself", async () => {
		expect(await gbpRate(database.db, "USD", "2026-03-02")).toBe(0.79);
		expect(
			await gbpRate(database.db, "usd", new Date("2026-03-05T18:00:00Z")),
		).toBe(0.8);
	});

	test("falls back to the latest rate up to 7 days before", async () => {
		expect(await gbpRate(database.db, "USD", "2026-03-04")).toBe(0.79);
		expect(await gbpRate(database.db, "USD", "2026-03-12")).toBe(0.8);
	});

	test("a rate older than 7 days, a later one only, or none is null, never 1", async () => {
		expect(await gbpRate(database.db, "USD", "2026-03-13")).toBeNull();
		expect(await gbpRate(database.db, "USD", "2026-03-01")).toBeNull();
		expect(await gbpRate(database.db, "CHF", "2026-03-02")).toBeNull();
	});

	test("GBP is 1, and toGbp converts with the rate of the date", async () => {
		expect(await gbpRate(database.db, "GBP", "1999-01-01")).toBe(1);
		expect(await toGbp(database.db, 300_000, "USD", "2026-03-02")).toBe(
			237_000,
		);
		expect(await toGbp(database.db, 100_000, "EUR", "2026-03-03")).toBe(85_000);
		expect(await toGbp(database.db, 100_000, "CHF", "2026-03-03")).toBeNull();
	});
});
