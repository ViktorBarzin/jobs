/**
 * Places (`profile.location-search`, `jobs.place-match`) against the
 * migrated GeoNames data: the matcher's golden cases, the search, name
 * resolution for the Setup Interview, `roles.match-places`, and migration
 * 0011, which turns Profile buckets into Places.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { runMigrations } from "@viktorbarzin/pg";
import { createTestDatabase } from "@viktorbarzin/pg/testing";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { app } from "#/app.config";
import { placeKey } from "#/lib/places";
import { companies, jobSources, roles } from "../db/schema.server";
import { DRIZZLE, migrationsBefore } from "../fakes/migrations-before.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { matchPlaces, type PlaceIndex } from "./match";
import { loadPlaceIndex, matchUnmatchedRoles } from "./match.server";
import {
	expandTargets,
	resolvePlaceNames,
	searchPlaces,
} from "./places.server";

const NYC = "city:5128581";
const SF = "city:5391959";
const LONDON = "city:2643743";
const ZURICH = "city:2657896";
const BENGALURU = "city:1277333";

let database: TestDb;
let index: PlaceIndex;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("places_test");
	index = await loadPlaceIndex(database.db);
});
afterAll(async () => {
	await database?.drop();
});

describe("placeKey", () => {
	test("profile.location-search: accents, case, dots and dashes aside", () => {
		expect(placeKey("Zürich")).toBe("zurich");
		expect(placeKey("ZURICH")).toBe("zurich");
		expect(placeKey("Washington, D.C.")).toBe("washington dc");
		expect(placeKey("US-NY-New York")).toBe("us ny new york");
		expect(placeKey("São Paulo")).toBe("sao paulo");
		expect(placeKey("Kraków")).toBe("krakow");
		expect(placeKey("Düsseldorf")).toBe("dusseldorf");
		expect(placeKey("Straße")).toBe("strasse");
	});
});

describe.skipIf(!testAdminUrl)("jobs.place-match: golden cases", () => {
	const match = (location: string, policy: string | null = null) =>
		matchPlaces(index, location, policy);

	test.each([
		["NYC"],
		["New York City"],
		["New York, NY"],
		["New York, New York, USA"],
		["US-NY-New York"],
		["Brooklyn, NY"],
	])("jobs.place-match: %p is New York City", (location) => {
		expect(match(location)).toEqual([NYC, "country:US"]);
	});

	test.each([
		["Zürich"],
		["Zurich, CH"],
		["Zurich"],
		["CH-Zurich-Observe"],
	])("jobs.place-match: %p is Zürich", (location) => {
		expect(match(location)).toEqual([ZURICH, "country:CH"]);
	});

	test.each([
		["Bengaluru"],
		["Bangalore"],
		["Bangalore, India"],
		["IN-Pune"],
	])("jobs.place-match: %p is a city in India", (location) => {
		const ids = match(location);
		expect(ids).toContain("country:IN");
		if (location !== "IN-Pune") expect(ids).toContain(BENGALURU);
	});

	test.each([
		["Remote (Switzerland)", ["remote:CH"]],
		["Remote - UK", ["remote:GB"]],
		["REMOTE (US/Canada)", ["remote:CA", "remote:US"]],
		["Remote - US/Canada", ["remote:CA", "remote:US"]],
		["Remote, CA, US", ["remote:US"]],
		["CA-Remote", ["remote:CA"]],
		["Remote - Georgia; Remote - New York", ["remote:US"]],
		["Remote - EMEA", ["remote:EMEA"]],
		["Remote", ["remote:any"]],
		["Worldwide", ["remote:any"]],
		// A named country narrows "anywhere".
		["Remote - Anywhere in the US", ["remote:US"]],
		["Remote - United States (Anywhere)", ["remote:US"]],
		["Remote, Global - US Hours", ["remote:US"]],
		// A word-like code alone with "Remote" is its country.
		["Remote, IN", ["remote:IN"]],
		["IN-Remote", ["remote:IN"]],
		["Remote (IN)", ["remote:IN"]],
		["Remote, IT", ["remote:IT"]],
		["Remote - AT", ["remote:AT"]],
		["Remote, BE", ["remote:BE"]],
		["Remote, NO", ["remote:NO"]],
		["Remote (Rest of World)", ["remote:any"]],
	])("jobs.place-match: %p is remote work from %p", (location, ids) => {
		expect(match(location, "remote")).toEqual(ids);
	});

	test("jobs.place-match: Europe is the EU region and each European country", () => {
		const ids = match("Remote - Europe");
		expect(ids).toContain("remote:EU");
		expect(ids).toContain("remote:GB");
		expect(ids).toContain("remote:CH");
		expect(ids).not.toContain("remote:US");
	});

	test("jobs.place-match: a named region narrows anywhere", () => {
		const ids = match("Anywhere in Europe");
		expect(ids).toContain("remote:EU");
		expect(ids).toContain("remote:GB");
		expect(ids).not.toContain("remote:any");
	});

	test("jobs.place-match: word-like codes the clause cannot place are not anywhere", () => {
		expect(match("REMOTE - MUST BE IN THE OFFICE")).not.toContain("remote:any");
	});

	test.each([
		["REMOTE IN ANY TIMEZONE"],
		["REMOTE AT HOME"],
		["REMOTE, NO TRAVEL"],
		["REMOTE ON CALL"],
	])("jobs.place-match: a word-like code in prose (%p) names no country", (location) => {
		// The code stays a word, and an unplaced code is not anywhere.
		expect(match(location, "remote")).toEqual([]);
	});

	test.each([
		["Hybrid - San Francisco", "hybrid", [SF, "country:US"]],
		["San Francisco, CA", null, [SF, "country:US"]],
		["SF", null, [SF, "country:US"]],
		["San Francisco, CA; New York, NY", null, [NYC, SF, "country:US"]],
		["San Francisco, CA / New York City, NY", null, [NYC, SF, "country:US"]],
		["London or Remote", null, [LONDON, "country:GB", "remote:GB"]],
		[
			"Cardiff, London or Remote (UK)",
			"remote",
			[LONDON, "city:2653822", "country:GB", "remote:GB"],
		],
		[
			"San Francisco, CA, US; Remote, US",
			"remote",
			[SF, "country:US", "remote:US"],
		],
		["San Francisco", "remote", ["remote:US"]],
		["Paris, France", null, ["city:2988507", "country:FR"]],
		["Toronto, CA", null, ["city:6167865", "country:CA"]],
		["JP-Tokyo", null, ["city:1850147", "country:JP"]],
		["Washington, D.C.", null, ["city:4140963", "country:US"]],
		["United States", null, ["country:US"]],
		["Georgia, USA, Remote", "remote", ["remote:US"]],
		["Ontario, CAN", null, ["country:CA"]],
		// A city named like a common word needs its country or state.
		["Sale, Manchester", null, ["city:2643123", "country:GB"]],
		// "OR" in capitals is Oregon; only a lower-case " or " cuts.
		["Salem, OR or Remote", null, ["city:5750162", "country:US", "remote:US"]],
		[
			"Maryland; Virginia; Washington, D.C.",
			null,
			["city:4140963", "country:US"],
		],
	])("jobs.place-match: %p (policy %p) names %p", (location, policy, ids) => {
		expect(match(location, policy)).toEqual(ids);
	});

	test.each([
		["Hybrid", "hybrid"],
		["Distributed", null],
		["In-Office", null],
		["", null],
		["", "remote"],
		["N/A", null],
		["Full-time", "remote"],
		["Applied AI Engineer", "remote"],
	])("jobs.place-match: %p (policy %p) names no Place", (location, policy) => {
		expect(match(location, policy)).toEqual([]);
	});

	test("jobs.place-match: capitals that are words are not countries", () => {
		expect(
			match(
				"Los Angeles, CA (MUST BE BASED IN LA OR WILL NOT BE CONSIDERED AT THIS TIME",
				"hybrid",
			),
		).toEqual(["city:5368361", "country:US"]);
	});
});

describe.skipIf(!testAdminUrl)("profile.location-search: search", () => {
	test("profile.location-search: prefix and accents aside; an equal name first, then by population", async () => {
		const zur = await searchPlaces(database.db, "zur");
		expect(zur[0]).toEqual({
			id: ZURICH,
			kind: "city",
			label: "Zürich, Switzerland",
		});
		const swi = (await searchPlaces(database.db, "Swit")).map((p) => p.id);
		expect(swi.slice(0, 2)).toEqual(["country:CH", "remote:CH"]);
		const remote = (await searchPlaces(database.db, "remote")).map(
			(p) => p.label,
		);
		expect(remote.slice(0, 4)).toEqual([
			"Remote, anywhere",
			"Remote, EMEA",
			"Remote, APAC",
			"Remote, EU",
		]);
		const lon = await searchPlaces(database.db, "LONDON");
		expect(lon[0]?.id).toBe(LONDON);
		expect(lon.map((p) => p.label)).toContain("London, Canada");
		expect((await searchPlaces(database.db, "nyc"))[0]?.id).toBe(NYC);
		expect(
			(await searchPlaces(database.db, "Remote, United Kingdom"))[0]?.id,
		).toBe("remote:GB");
	});

	test("profile.location-search: an equal name or country code, then a Place's own name, rank before alias matches; remote twins take only the slots left unless the query says remote", async () => {
		const ids = async (query: string) =>
			(await searchPlaces(database.db, query)).map((p) => p.id);
		expect((await ids("ber"))[0]).toBe("city:2950159");
		expect((await ids("united")).slice(0, 3)).toEqual([
			"country:US",
			"country:GB",
			"country:AE",
		]);
		expect((await ids("ch"))[0]).toBe("country:CH");
		expect(await ids("s")).toContain("country:ES");
		const united = await ids("united");
		const firstRemote = united.findIndex((id) => id.startsWith("remote:"));
		expect(
			united.slice(firstRemote).every((id) => id.startsWith("remote:")),
		).toBe(true);
		expect((await ids("remote sw")).slice(0, 2)).toEqual([
			"remote:SE",
			"remote:CH",
		]);
	});

	test("profile.location-search: at most 8 results; an empty or symbol-only query finds none", async () => {
		expect(await searchPlaces(database.db, "s")).toHaveLength(8);
		expect(await searchPlaces(database.db, "  ")).toEqual([]);
		expect(await searchPlaces(database.db, "%_'")).toEqual([]);
	});

	test("profile.location-search: every city over 15,000 people and every country is a Place", async () => {
		const rows = z
			.array(z.object({ kind: z.string(), n: z.coerce.number() }))
			.parse(
				await database.db.execute(
					sql`select kind, count(*) as n from places group by kind order by kind`,
				),
			);
		const count = Object.fromEntries(rows.map((r) => [r.kind, r.n]));
		expect(count.country).toBe(252);
		expect(count.remote).toBe(252 + 4);
		expect(count.city).toBeGreaterThan(30_000);
	});

	test("jobs.place-match: a remote target also takes the regions that hold it", async () => {
		expect((await expandTargets(database.db, ["remote:CH"])).sort()).toEqual([
			"remote:CH",
			"remote:EMEA",
			"remote:any",
		]);
		expect((await expandTargets(database.db, ["remote:DE"])).sort()).toEqual([
			"remote:DE",
			"remote:EMEA",
			"remote:EU",
			"remote:any",
		]);
		expect(await expandTargets(database.db, [LONDON])).toEqual([LONDON]);
	});

	test("profile.location-search: the Setup Interview's place names become Places; unknown names are left out", async () => {
		const places = await resolvePlaceNames(database.db, [
			"London",
			"Remote, United Kingdom",
			"Zurich, CH",
			"Switzerland",
			"Xyzzyville",
			"london",
			"Europe",
		]);
		expect(places.map((p) => p.id)).toEqual([
			LONDON,
			"remote:GB",
			ZURICH,
			"country:CH",
			// A region is remote work, as the matcher reads "Europe".
			"remote:EU",
		]);
	});
});

describe.skipIf(!testAdminUrl)("roles.match-places", () => {
	test("jobs.place-match: the job fills place_ids where it is null, a batch at a time, and a second run finds nothing", async () => {
		const [source] = await database.db
			.select()
			.from(jobSources)
			.where(eq(jobSources.slug, "greenhouse"));
		const [company] = await database.db
			.insert(companies)
			.values({ slug: "backfill-co", displayName: "Backfill Co" })
			.returning();
		if (!source || !company) throw new Error("seed");
		const locations = ["Zurich, CH", "Remote - UK", "Hybrid", "NYC"];
		const total = 1_003;
		await database.db.insert(roles).values(
			Array.from({ length: total }, (_, i) => ({
				companyId: company.id,
				jobSourceId: source.id,
				externalId: `backfill-${i}`,
				title: "Engineer",
				location: locations[i % locations.length] ?? "",
				remotePolicy: i % locations.length === 1 ? ("remote" as const) : null,
				level: "mid",
				applyUrl: "https://jobs.example/backfill",
				dedupKey: `backfill${String(i).padStart(8, "0")}`,
			})),
		);
		expect(await matchUnmatchedRoles(database.db)).toBe(total);
		const rows = await database.db
			.select({ location: roles.location, placeIds: roles.placeIds })
			.from(roles)
			.where(eq(roles.companyId, company.id));
		const byLocation = new Map(rows.map((r) => [r.location, r.placeIds]));
		expect(Object.fromEntries(byLocation)).toEqual({
			"Zurich, CH": [ZURICH, "country:CH"],
			"Remote - UK": ["remote:GB"],
			Hybrid: [],
			NYC: [NYC, "country:US"],
		});
		expect(rows.every((r) => r.placeIds !== null)).toBe(true);
		expect(await matchUnmatchedRoles(database.db)).toBe(0);
	});
});

const targetRows = z.array(
	z.object({ user_sub: z.string(), target_places: z.array(z.string()) }),
);

describe.skipIf(!testAdminUrl)("migration 0011", () => {
	test("profile.location-search: Profile location buckets become Places as settled, city slugs by name, unknown slugs dropped", async () => {
		if (!testAdminUrl) return;
		const target = await createTestDatabase({
			adminUrl: testAdminUrl,
			prefix: "target_places",
		});
		const client = new Bun.SQL(target.url, { max: 1 });
		const before = migrationsBefore("0011_profile_target_places");
		try {
			await runMigrations(client, {
				migrationsFolder: before,
				lockKey: app.migrationLockKey,
			});
			await client`insert into profiles (user_sub, target_locations) values
				('viktor', '{london,remote_global,remote_us}'),
				('regions', '{remote_uk,remote_eu,remote_emea,remote_apac}'),
				('slugs', '{reykjavik,san-francisco,xyzzyville,london}'),
				('none', '{}')`;
			await runMigrations(client, {
				migrationsFolder: DRIZZLE,
				lockKey: app.migrationLockKey,
			});
			const rows = targetRows.parse(
				await client`select user_sub, target_places from profiles order by user_sub`,
			);
			expect(rows).toEqual([
				{ user_sub: "none", target_places: [] },
				{
					user_sub: "regions",
					target_places: [
						"remote:GB",
						"remote:EU",
						"remote:EMEA",
						"remote:APAC",
					],
				},
				{
					user_sub: "slugs",
					target_places: ["city:3413829", SF, LONDON],
				},
				{
					user_sub: "viktor",
					target_places: [LONDON, "remote:any", "remote:US"],
				},
			]);
		} finally {
			rmSync(before, { recursive: true, force: true });
			await client.close();
			await target.drop();
		}
	}, 60_000);
});
