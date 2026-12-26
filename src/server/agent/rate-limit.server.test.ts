/**
 * The rate count (spec 003 `api.rate-limit`, data-model.md
 * `api_rate_counts`) on a real Postgres: one upsert per request per bucket
 * and minute, 120 allowed, the 121st refused with the seconds left in the
 * minute.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { apiRateCounts } from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import {
	countRequest,
	enforceRateLimit,
	minuteOf,
	RATE_LIMIT_PER_MINUTE,
	RateLimitedError,
	rateBucket,
} from "./rate-limit.server";

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("agent_rate");
}, 60_000);
afterAll(async () => {
	await database?.drop();
});

const AT = new Date("2027-01-12T10:00:45.250Z");

describe("buckets", () => {
	test("a key's requests count under the key, a JWT User's under the sub", () => {
		expect(rateBucket({ keyId: "k-1", sub: "s-1" })).toBe("key:k-1");
		expect(rateBucket({ keyId: null, sub: "s-1" })).toBe("sub:s-1");
		expect(minuteOf(AT)).toEqual(new Date("2027-01-12T10:00:00.000Z"));
	});
});

describe.skipIf(!testAdminUrl)("api.rate-limit: the count", () => {
	test("api.rate-limit: one row per bucket and minute, counted up", async () => {
		expect(await countRequest(database.db, "key:a", AT)).toBe(1);
		expect(await countRequest(database.db, "key:a", AT)).toBe(2);
		expect(await countRequest(database.db, "key:b", AT)).toBe(1);
		expect(
			await countRequest(
				database.db,
				"key:a",
				new Date("2027-01-12T10:01:00Z"),
			),
		).toBe(1);
		const rows = await database.db
			.select()
			.from(apiRateCounts)
			.orderBy(apiRateCounts.bucket, apiRateCounts.minute);
		expect(
			rows.map((r) => [r.bucket, r.minute.toISOString(), r.count]),
		).toEqual([
			["key:a", "2027-01-12T10:00:00.000Z", 2],
			["key:a", "2027-01-12T10:01:00.000Z", 1],
			["key:b", "2027-01-12T10:00:00.000Z", 1],
		]);
	});

	test("api.rate-limit: 120 pass, the 121st is 429 rate_limited with Retry-After 15", async () => {
		const caller = { keyId: null, sub: "busy" };
		for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i += 1)
			await enforceRateLimit(database.db, caller, AT);
		const err = await enforceRateLimit(database.db, caller, AT).then(
			() => null,
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(RateLimitedError);
		const limited = err as RateLimitedError;
		expect({
			status: limited.status,
			code: limited.code,
			retryAfter: limited.retryAfterSeconds,
		}).toEqual({ status: 429, code: "rate_limited", retryAfter: 15 });
	});
});
