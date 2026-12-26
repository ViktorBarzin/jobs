/**
 * The agent API rate limit (spec 003 `api.rate-limit`, data-model.md
 * `api_rate_counts`): 120 requests a minute per API Key, and per User for
 * JWT and session callers. One upsert per request counts it in Postgres,
 * so two pods share the count; `maintenance.sweep` deletes rows over an
 * hour old.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { sql } from "drizzle-orm";

import { apiRateCounts } from "../db/schema.server";
import type { Db, Tx } from "../db.server";

export const RATE_LIMIT_PER_MINUTE = 120;
const MINUTE_MS = 60_000;

/** 429 `rate_limited`; the response carries `Retry-After: retryAfterSeconds`. */
export class RateLimitedError extends ApiError {
	readonly retryAfterSeconds: number;
	constructor(retryAfterSeconds: number) {
		super(
			429,
			"rate_limited",
			`over ${RATE_LIMIT_PER_MINUTE} requests a minute; retry in ${retryAfterSeconds} s`,
		);
		this.name = "RateLimitedError";
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

/** The bucket of an API Key's requests. */
export function keyBucket(apiKeyId: string): string {
	return `key:${apiKeyId}`;
}

/** The bucket of a JWT or session caller's requests. */
export function subBucket(sub: string): string {
	return `sub:${sub}`;
}

/** A caller's bucket: its key's, else its User's. */
export function rateBucket(caller: {
	keyId: string | null;
	sub: string;
}): string {
	return caller.keyId === null
		? subBucket(caller.sub)
		: keyBucket(caller.keyId);
}

/** The start of the minute holding `now`. */
export function minuteOf(now: Date): Date {
	return new Date(Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS);
}

/** Counts one request in `bucket` for the minute of `now`; returns the count so far, this one included. */
export async function countRequest(
	db: Db | Tx,
	bucket: string,
	now: Date,
): Promise<number> {
	const [row] = await db
		.insert(apiRateCounts)
		.values({ bucket, minute: minuteOf(now), count: 1 })
		.onConflictDoUpdate({
			target: [apiRateCounts.bucket, apiRateCounts.minute],
			set: { count: sql`${apiRateCounts.count} + 1` },
		})
		.returning({ count: apiRateCounts.count });
	if (!row) throw new Error("the rate count was not written");
	return row.count;
}

/** Counts the request and throws RateLimitedError past the limit, with the seconds left in the minute. */
export async function enforceRateLimit(
	db: Db | Tx,
	caller: { keyId: string | null; sub: string },
	now: Date,
): Promise<void> {
	const n = await countRequest(db, rateBucket(caller), now);
	if (n <= RATE_LIMIT_PER_MINUTE) return;
	const left = minuteOf(now).getTime() + MINUTE_MS - now.getTime();
	throw new RateLimitedError(Math.max(1, Math.ceil(left / 1000)));
}
