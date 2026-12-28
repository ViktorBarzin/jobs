/**
 * Role matching (`jobs.place-match`) against the database: the place index,
 * loaded once per process (Places change only by migration), and
 * `roles.match-places` (contracts/jobs.md), which fills `roles.place_ids`
 * where it is null: every Role after migration 0009, and every Role again
 * after a migration that sets it back to null when the matcher changes.
 * New and updated Roles are matched at ingest (sources/store.server.ts).
 */
import { asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { jobsKeys } from "#/lib/query-keys";
import { placeNames, places, roles } from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { publishShared } from "../publish.server";
import { buildPlaceIndex, matchPlaces, type PlaceIndex } from "./match";
import { placeIdsLiteral } from "./places.server";

let cached: Promise<PlaceIndex> | null = null;

async function readIndex(db: Db | Tx): Promise<PlaceIndex> {
	const kinds = ["city", "country"] as const;
	const rows = await db
		.select({
			id: places.id,
			kind: places.kind,
			countryCode: places.countryCode,
			admin1: places.admin1,
			admin1Name: places.admin1Name,
			continent: places.continent,
			population: places.population,
		})
		.from(places)
		.where(inArray(places.kind, [...kinds]));
	const names = await db
		.select({ key: placeNames.key, placeId: placeNames.placeId })
		.from(placeNames)
		.innerJoin(places, eq(places.id, placeNames.placeId))
		.where(inArray(places.kind, [...kinds]));
	return buildPlaceIndex(
		rows,
		names.map((n) => [n.key, n.placeId] as const),
	);
}

/** The place index, read on first use; a failed read is retried next time. */
export function loadPlaceIndex(db: Db | Tx): Promise<PlaceIndex> {
	if (!cached)
		cached = readIndex(db).catch((err: unknown) => {
			cached = null;
			throw err;
		});
	return cached;
}

export const MATCH_BATCH = 1_000;

/**
 * Matches every Role whose `place_ids` is null, a batch at a time; the
 * number matched. Publishes the Roles keys once when it matched any.
 */
export async function matchUnmatchedRoles(db: Db): Promise<number> {
	const index = await loadPlaceIndex(db);
	let total = 0;
	for (;;) {
		const batch = await db
			.select({
				id: roles.id,
				location: roles.location,
				remotePolicy: roles.remotePolicy,
			})
			.from(roles)
			.where(isNull(roles.placeIds))
			.orderBy(asc(roles.id))
			.limit(MATCH_BATCH);
		if (batch.length === 0) break;
		const values = sql.join(
			batch.map(
				(r) =>
					sql`(${r.id}::bigint, ${placeIdsLiteral(matchPlaces(index, r.location, r.remotePolicy))}::text[])`,
			),
			sql`, `,
		);
		// A Role ingest matched since the select keeps that match.
		await db.execute(
			sql`update ${roles} set place_ids = v.ids from (values ${values}) as v(id, ids) where ${roles.id} = v.id and ${roles.placeIds} is null`,
		);
		total += batch.length;
		if (batch.length < MATCH_BATCH) break;
	}
	if (total > 0)
		await db.transaction((tx) => publishShared(tx, [jobsKeys.all], null));
	return total;
}
