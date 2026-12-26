/**
 * Comp Points from recruiter mail (research R9): one row per dedupe key, a
 * sighting per User, and the Market Bucket's distinct-User counter. No
 * column links a Comp Point to a User, a thread or a recruiter (ADR-0003);
 * the sighting is the only link, and account deletion removes it while
 * `seen_by_users` and `market_buckets.user_count` stay
 * (`account.delete-keeps-comp-points`).
 */
import { and, eq, ne, sql } from "drizzle-orm";

import { hasAmount, type PayRange } from "#/lib/pay";
import { marketKeys } from "#/lib/query-keys";
import {
	compPointSightings,
	compPoints,
	jobSources,
	marketBuckets,
} from "../db/schema.server";
import type { Tx } from "../db.server";
import { publishShared } from "../publish.server";
import type { CompPointInput } from "../seams";
import { compPointDedupeKey } from "./dedupe.server";

/** A recruiter who names no currency is taken to mean pounds (the Market is London-centric). */
const DEFAULT_CURRENCY = "GBP";

function ends(range: PayRange | null): {
	min: number | null;
	max: number | null;
} {
	return { min: range?.min ?? null, max: range?.max ?? null };
}

/**
 * Records the stated pay as a Comp Point and the User's sighting, inside
 * the caller's transaction. Null when the pay names no amount. The Market
 * is told to refetch at COMMIT when the sighting is new.
 */
export async function recordFromStatedPay(
	tx: Tx,
	input: CompPointInput,
): Promise<{ compPointId: string } | null> {
	const { pay } = input;
	if (!hasAmount(pay)) return null;
	const currency = (pay.currency ?? DEFAULT_CURRENCY).toUpperCase();
	const level = input.level || null;
	const bucketLevel = level ?? "";
	const { locationBucket, companyId } = input;

	const [source] = await tx
		.select({ id: jobSources.id })
		.from(jobSources)
		.where(eq(jobSources.slug, "recruiter_mail"));
	if (!source) throw new Error("job_sources has no recruiter_mail row");

	// The bucket row is locked first, so two recordings in one bucket take
	// turns and a User entering it is counted once.
	await tx
		.insert(marketBuckets)
		.values({ companyId, level: bucketLevel, locationBucket, userCount: 0 })
		.onConflictDoNothing();
	const bucket = and(
		eq(marketBuckets.companyId, companyId),
		eq(marketBuckets.level, bucketLevel),
		eq(marketBuckets.locationBucket, locationBucket),
	);
	await tx
		.select({ userCount: marketBuckets.userCount })
		.from(marketBuckets)
		.where(bucket)
		.for("update");

	const base = ends(pay.base);
	const bonus = ends(pay.bonus);
	const equity = ends(pay.equity);
	const total = ends(pay.total);
	const [point] = await tx
		.insert(compPoints)
		.values({
			origin: "recruiter_mail",
			jobSourceId: source.id,
			dedupeKey: compPointDedupeKey({
				companyId,
				level,
				locationBucket,
				currency,
				pay,
			}),
			companyId,
			level,
			locationBucket,
			currency,
			baseMin: base.min,
			baseMax: base.max,
			bonusMin: bonus.min,
			bonusMax: bonus.max,
			equityMin: equity.min,
			equityMax: equity.max,
			totalMin: total.min,
			totalMax: total.max,
			observedOn: input.observedOn,
			lastSeenOn: input.observedOn,
		})
		.onConflictDoUpdate({
			target: compPoints.dedupeKey,
			targetWhere: sql`${compPoints.dedupeKey} is not null`,
			set: {
				observedOn: sql`least(${compPoints.observedOn}, excluded.observed_on)`,
				lastSeenOn: sql`greatest(${compPoints.lastSeenOn}, excluded.last_seen_on)`,
			},
		})
		.returning({ id: compPoints.id });
	if (!point) throw new Error("comp_points upsert returned no row");

	const sighted = await tx
		.insert(compPointSightings)
		.values({ compPointId: point.id, userSub: input.userSub })
		.onConflictDoNothing()
		.returning({ compPointId: compPointSightings.compPointId });
	if (sighted.length === 0) return { compPointId: point.id };

	await tx
		.update(compPoints)
		.set({ seenByUsers: sql`${compPoints.seenByUsers} + 1` })
		.where(eq(compPoints.id, point.id));
	const [earlier] = await tx
		.select({ compPointId: compPointSightings.compPointId })
		.from(compPointSightings)
		.innerJoin(compPoints, eq(compPoints.id, compPointSightings.compPointId))
		.where(
			and(
				eq(compPointSightings.userSub, input.userSub),
				ne(compPointSightings.compPointId, point.id),
				eq(compPoints.companyId, companyId),
				sql`coalesce(${compPoints.level}, '') = ${bucketLevel}`,
				eq(compPoints.locationBucket, locationBucket),
			),
		)
		.limit(1);
	if (!earlier)
		await tx
			.update(marketBuckets)
			.set({ userCount: sql`${marketBuckets.userCount} + 1` })
			.where(bucket);
	await publishShared(tx, [marketKeys.all]);
	return { compPointId: point.id };
}
