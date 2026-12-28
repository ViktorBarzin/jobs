/**
 * Places (`profile.location-search`): search for the field and the agent
 * API, labels for chips and the Fit prompt, and the target expansion the
 * Roles filter uses (`jobs.place-match`). Places are shared data loaded by
 * migration 0010 (scripts/places/generate.ts).
 */
import { ApiError } from "@viktorbarzin/runtime";
import { and, desc, eq, inArray, isNull, like, ne, or, sql } from "drizzle-orm";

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
 * `placeKey` of a Place's own name, in SQL; it gives placeKey's answer for
 * every name migration 0010 loads. A mark outside U+0300 to U+036F would
 * stay, and that Place would rank as an alias match.
 */
const nameKey = sql`trim(regexp_replace(regexp_replace(replace(translate(replace(replace(replace(replace(lower(regexp_replace(normalize(${places.name}, NFKD), ${"[\u0300-\u036f]"}, '', 'g')), 'ß', 'ss'), 'æ', 'ae'), 'œ', 'oe'), 'þ', 'th'), 'øđðłı', 'oddli'), '&', ' and '), ${"[.'’`ʻ]"}, '', 'g'), '[^a-z0-9]+', ' ', 'g'))`;

/**
 * Places with a name that starts with `query`, accents and case aside
 * (`profile.location-search`), in this order: a name or country code equal
 * to the query ("nyc", "ch"); a Place whose own name starts with it before
 * one that only another name matches ("united" gives the United Arab
 * Emirates before Mexico, the "United Mexican States"); then the most
 * populous, a country before a city of the same size. Without the word
 * "remote" in the query, a remote Place comes after every other, so the
 * "Remote, <country>" twins take only the slots left over.
 */
export async function searchPlaces(
	db: Db | Tx,
	query: string,
	limit: number = PLACE_SEARCH_LIMIT,
): Promise<PlaceView[]> {
	const key = placeKey(query.slice(0, MAX_PLACE_QUERY));
	if (!key) return [];
	// The key holds only a-z, 0-9 and spaces, so it needs no LIKE escape.
	const prefix = `${key}%`;
	const matched = db
		.selectDistinct({ id: placeNames.placeId })
		.from(placeNames)
		.where(like(placeNames.key, prefix));
	const wantsRemote = key.split(" ").includes("remote");
	const exact = sql`(exists (select 1 from ${placeNames} where ${placeNames.placeId} = ${places.id} and ${placeNames.key} = ${key}) or (${places.kind} <> 'city' and ${places.countryCode} is not null and lower(${places.countryCode}) = ${key}))`;
	return db
		.select({ id: places.id, kind: places.kind, label: places.label })
		.from(places)
		.where(inArray(places.id, matched))
		.orderBy(
			...(wantsRemote ? [] : [sql`(${places.kind} = 'remote')`]),
			desc(exact),
			desc(sql`(${nameKey} like ${prefix})`),
			desc(places.population),
			sql`(${places.kind} = 'city')`,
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
 * that exact name, else with the name before the first comma. A remote
 * country only for a name that says remote; a region is remote work, as the
 * matcher reads it ("Europe" is Remote, EU; "EMEA" is Remote, EMEA). Names
 * with none are left out.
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
						key.startsWith("remote")
							? undefined
							: or(ne(places.kind, "remote"), isNull(places.countryCode)),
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
