/**
 * Places (`profile.location-search`): search for the field and the agent
 * API, labels for chips and the Fit prompt, and the target expansion the
 * Roles filter uses (`jobs.place-match`). Places are shared data loaded by
 * migration 0010 (scripts/places/generate.ts).
 */
import { ApiError } from "@viktorbarzin/runtime";
import { and, desc, eq, inArray, like, ne, sql } from "drizzle-orm";

import {
	MAX_PLACE_QUERY,
	PLACE_SEARCH_LIMIT,
	type PlaceView,
	placeKey,
} from "#/lib/places";
import { placeNames, places } from "../db/schema.server";
import type { Db, Tx } from "../db.server";

/** As a Postgres array literal; Place ids hold only letters, digits and `:`. */
export function placeIdsLiteral(ids: readonly string[]): string {
	return `{${ids.join(",")}}`;
}

/**
 * Places whose name starts with `query`, accents and case aside: countries
 * and regions before cities of the same size, most populous first.
 */
export async function searchPlaces(
	db: Db | Tx,
	query: string,
	limit: number = PLACE_SEARCH_LIMIT,
): Promise<PlaceView[]> {
	const key = placeKey(query.slice(0, MAX_PLACE_QUERY));
	if (!key) return [];
	// The key holds only a-z, 0-9 and spaces, so it needs no LIKE escape.
	const matched = db
		.selectDistinct({ id: placeNames.placeId })
		.from(placeNames)
		.where(like(placeNames.key, `${key}%`));
	return db
		.select({ id: places.id, kind: places.kind, label: places.label })
		.from(places)
		.where(inArray(places.id, matched))
		.orderBy(
			sql`(${places.kind} = 'city')`,
			desc(places.population),
			sql`(${places.kind} = 'remote')`,
			places.id,
		)
		.limit(limit);
}

/** The Places of `ids` in that order; unknown ids are left out. */
export async function placesByIds(
	db: Db | Tx,
	ids: readonly string[],
): Promise<PlaceView[]> {
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: places.id, kind: places.kind, label: places.label })
		.from(places)
		.where(inArray(places.id, [...ids]));
	const byId = new Map(rows.map((r) => [r.id, r]));
	return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The ids as given, deduplicated; a 400 naming any that is not a Place. */
export async function checkPlaceIds(
	db: Db | Tx,
	ids: readonly string[],
): Promise<string[]> {
	const unique = [...new Set(ids)];
	const known = new Set((await placesByIds(db, unique)).map((p) => p.id));
	const unknown = unique.filter((id) => !known.has(id));
	if (unknown.length > 0)
		throw new ApiError(
			400,
			"unknown_place",
			`not a Place: ${unknown.join(", ")}; search_places gives the ids`,
		);
	return unique;
}

/**
 * The Place ids a Role's `place_ids` must share for these targets
 * (`jobs.place-match`): the targets, plus for a remote target each remote
 * region that holds it ("Remote, Switzerland" also takes Roles open to
 * EMEA or anywhere). City and country targets need nothing more: a Role
 * in a city also names its country.
 */
export async function expandTargets(
	db: Db | Tx,
	targets: readonly string[],
): Promise<string[]> {
	if (targets.length === 0) return [];
	const rows = await db
		.select({ regions: places.regions })
		.from(places)
		.where(and(inArray(places.id, [...targets]), eq(places.kind, "remote")));
	return [...new Set([...targets, ...rows.flatMap((r) => r.regions)])];
}

/**
 * A Place for each name the Setup Interview's model proposes ("London",
 * "Remote, United Kingdom", "Zurich, CH"): the most populous Place with
 * that exact name, else with the name before the first comma. Remote
 * Places only for a name that says remote. Names with none are left out.
 */
export async function resolvePlaceNames(
	db: Db | Tx,
	names: readonly string[],
): Promise<PlaceView[]> {
	const out: PlaceView[] = [];
	for (const name of names) {
		const tries = [name, name.split(",")[0] ?? ""].map(placeKey);
		for (const key of tries) {
			if (!key) continue;
			const [hit] = await db
				.select({ id: places.id, kind: places.kind, label: places.label })
				.from(placeNames)
				.innerJoin(places, eq(places.id, placeNames.placeId))
				.where(
					and(
						eq(placeNames.key, key),
						key.startsWith("remote") ? undefined : ne(places.kind, "remote"),
					),
				)
				.orderBy(desc(places.population), places.id)
				.limit(1);
			if (hit) {
				if (!out.some((p) => p.id === hit.id)) out.push(hit);
				break;
			}
		}
	}
	return out;
}
