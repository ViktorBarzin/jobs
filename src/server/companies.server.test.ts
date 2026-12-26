/** Companies are shared and matched by the legacy slug (job-hunter `normalise_company_slug`). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { companySlug, findOrCreateCompany } from "./companies.server";
import { companies } from "./db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "./fakes/test-database.server";

describe("companySlug", () => {
	test.each([
		["Jane Street", "jane-street"],
		["  Helix Payments Ltd. ", "helix-payments-ltd"],
		["AT&T", "at-t"],
		["--Quanta   Labs--", "quanta-labs"],
		["Société Générale", "soci-t-g-n-rale"],
		["!!!", ""],
	])("%p is %p", (name, slug) => {
		expect(companySlug(name)).toBe(slug);
	});

	test("is at most 200 characters with no trailing dash", () => {
		const slug = companySlug(`${"a".repeat(199)} b`);
		expect(slug.length).toBeLessThanOrEqual(200);
		expect(slug.endsWith("-")).toBe(false);
	});
});

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("companies_test");
});
afterAll(async () => {
	await database?.drop();
});

describe.skipIf(!testAdminUrl)("findOrCreateCompany", () => {
	test("creates once and finds the same row by slug, also under concurrency", async () => {
		const results = await Promise.all(
			["Helix Payments", "helix payments", "HELIX-PAYMENTS"].map((name) =>
				database.db.transaction((tx) => findOrCreateCompany(tx, name)),
			),
		);
		const ids = new Set(results.map((c) => c?.id));
		expect(ids.size).toBe(1);
		const rows = await database.db.select().from(companies);
		expect(rows.filter((r) => r.slug === "helix-payments")).toHaveLength(1);
	});

	test("a name with no letters or digits makes no company", async () => {
		expect(await findOrCreateCompany(database.db, "  ...  ")).toBeNull();
	});
});
