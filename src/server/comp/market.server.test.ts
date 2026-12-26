/**
 * Quickstart Q9 (US3): Comp Points from recruiter mail, their sightings, the
 * Market Bucket counter and the one-statement Market query (research R9).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";

import type { StatedPay } from "#/lib/pay";
import {
	companies,
	compPointSightings,
	compPoints,
	fxRates,
	jobSources,
	marketBuckets,
	profiles,
} from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import type { CompPointInput } from "../seams";
import { loadMyFloor } from "./floor.server";
import { bucketsForCompany, loadMarket } from "./market.server";
import { recordFromStatedPay } from "./points.server";
import { createCompSeam, createMarketSeam } from "./seam.server";

function daysAgo(days: number): string {
	const date = new Date();
	date.setUTCDate(date.getUTCDate() - days);
	return date.toISOString().slice(0, 10);
}
const RECENT = daysAgo(20);

function band(
	base: [number, number],
	extra: Partial<Omit<StatedPay, "base" | "text">> = {},
): StatedPay {
	return {
		currency: "GBP",
		base: { min: base[0], max: base[1] },
		bonus: null,
		equity: null,
		total: null,
		text: null,
		...extra,
	};
}

/** Three bands with every part stated, so each figure has a median and a range. */
const BANDS: StatedPay[] = [
	band([100_000, 120_000], {
		bonus: { min: 10_000, max: 10_000 },
		equity: { min: 20_000, max: 20_000 },
		total: { min: 130_000, max: 150_000 },
	}),
	band([130_000, 150_000], {
		bonus: { min: 20_000, max: 20_000 },
		equity: { min: 30_000, max: 30_000 },
		total: { min: 180_000, max: 200_000 },
	}),
	band([160_000, 180_000], {
		bonus: { min: 30_000, max: 30_000 },
		equity: { min: 40_000, max: 40_000 },
		total: { min: 230_000, max: 250_000 },
	}),
];

let database: TestDb;
let levelsFyi: number;
/** `comp_points.origin` as the migrations made it, before the widening below. */
let migratedOriginWidth: number | null = null;

async function company(name: string): Promise<number> {
	const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
	const [row] = await database.db
		.insert(companies)
		.values({ slug, displayName: name })
		.returning({ id: companies.id });
	if (!row) throw new Error("no company");
	return row.id;
}

async function record(
	userSub: string,
	companyId: number,
	pay: StatedPay,
	extra: Partial<CompPointInput> = {},
) {
	return database.db.transaction((tx) =>
		recordFromStatedPay(tx, {
			userSub,
			companyId,
			level: "senior",
			locationBucket: "london",
			pay,
			observedOn: RECENT,
			...extra,
		}),
	);
}

/** A levels.fyi-style Job Source Comp Point, written as the source would. */
async function sourcePoint(
	companyId: number,
	key: string,
	values: Partial<typeof compPoints.$inferInsert> = {},
) {
	await database.db.insert(compPoints).values({
		origin: "job_source",
		jobSourceId: levelsFyi,
		externalKey: key,
		companyId,
		level: "senior",
		locationBucket: "london",
		currency: "GBP",
		baseMin: 150_000,
		baseMax: 150_000,
		observedOn: RECENT,
		lastSeenOn: RECENT,
		...values,
	});
}

async function pointsOf(companyId: number) {
	return database.db
		.select()
		.from(compPoints)
		.where(eq(compPoints.companyId, companyId));
}

async function userCount(companyId: number, level = "senior") {
	const [row] = await database.db
		.select({ n: marketBuckets.userCount })
		.from(marketBuckets)
		.where(
			and(
				eq(marketBuckets.companyId, companyId),
				eq(marketBuckets.level, level),
				eq(marketBuckets.locationBucket, "london"),
			),
		);
	return row?.n ?? null;
}

async function marketFor(companyId: number) {
	return bucketsForCompany(database.db, companyId);
}

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("comp_market_test");
	const [width] = await database.db.execute(sql`
		select character_maximum_length as n from information_schema.columns
		where table_name = 'comp_points' and column_name = 'origin'`);
	migratedOriginWidth = width ? Number(width.n) : null;
	const [source] = await database.db
		.select({ id: jobSources.id })
		.from(jobSources)
		.where(eq(jobSources.slug, "levels_fyi"));
	if (!source) throw new Error("no levels_fyi source");
	levelsFyi = source.id;
	await database.db.insert(fxRates).values([
		{ date: "2026-03-02", currency: "USD", gbpRate: 0.79 },
		{ date: "2026-03-05", currency: "USD", gbpRate: 0.8 },
	]);
});
afterAll(async () => {
	await database?.drop();
});

describe.skipIf(!testAdminUrl)("schema", () => {
	test("comp_points.origin, as migrated, holds 'recruiter_mail'", () => {
		expect(migratedOriginWidth ?? 0).toBeGreaterThanOrEqual(
			"recruiter_mail".length,
		);
	});
});

describe.skipIf(!testAdminUrl)("Q9: pooled Market Buckets", () => {
	let x: number;

	test("market.k-threshold: 3 recruiter-mail Comp Points from User A only are hidden and not named", async () => {
		x = await company("Company X");
		for (const pay of BANDS)
			expect(await record("user-a", x, pay)).not.toBeNull();
		expect(await pointsOf(x)).toHaveLength(3);
		expect(await userCount(x)).toBe(1);
		expect(await marketFor(x)).toEqual([]);
		const page = await loadMarket(database.db, { companyId: x });
		expect(page.buckets).toEqual([]);
		expect(page.hidden).toEqual([]);
		// A filtered count would say this one User heard from Company X.
		expect(page.hiddenSingleUser).toBe(0);
		expect(
			(await loadMarket(database.db, { company: "company x" }))
				.hiddenSingleUser,
		).toBe(0);
		expect((await loadMarket(database.db)).hiddenSingleUser).toBe(1);
	});

	test("market.dedupe-bands: the same band from User B is the same Comp Point, seen by 2, and the bucket shows in GBP", async () => {
		const [first] = BANDS;
		if (!first) throw new Error("no band");
		const again = await record("user-b", x, first);
		const points = await pointsOf(x);
		expect(points).toHaveLength(3);
		const seen = points.find((p) => p.id === again?.compPointId);
		expect(seen?.seenByUsers).toBe(2);
		expect(await userCount(x)).toBe(2);

		const buckets = await marketFor(x);
		expect(buckets).toEqual([
			{
				company: "Company X",
				level: "senior",
				location: "london",
				points: 3,
				base: { median: 140_000, min: 110_000, max: 170_000 },
				bonus: { median: 20_000, min: 10_000, max: 30_000 },
				equity: { median: 30_000, min: 20_000, max: 40_000 },
				total: { median: 190_000, min: 140_000, max: 240_000 },
			},
		]);
	});

	test("market.dedupe-bands: the same band from User C is still one Comp Point, now seen by 3 (US3 scenario 3)", async () => {
		const [first] = BANDS;
		if (!first) throw new Error("no band");
		const third = await record("user-c", x, first);
		const points = await pointsOf(x);
		expect(points).toHaveLength(3);
		expect(points.find((p) => p.id === third?.compPointId)?.seenByUsers).toBe(
			3,
		);
		expect(await userCount(x)).toBe(3);
	});

	test("market.dedupe-bands: a User seeing the same band twice, or a band within rounding, changes no count", async () => {
		const [first] = BANDS;
		if (!first) throw new Error("no band");
		const nudged = band([100_400, 119_800], {
			bonus: { min: 10_200, max: 10_200 },
			equity: { min: 19_900, max: 19_900 },
			total: { min: 130_000, max: 150_300 },
		});
		const one = await record("user-a", x, first);
		const two = await record("user-a", x, nudged);
		expect(two?.compPointId).toBe(one?.compPointId ?? "");
		const points = await pointsOf(x);
		expect(points).toHaveLength(3);
		expect(points.find((p) => p.id === one?.compPointId)?.seenByUsers).toBe(3);
		expect(await userCount(x)).toBe(3);
	});

	test("account.delete-keeps-comp-points: deleting a User's sightings keeps seen_by_users, user_count and the bucket", async () => {
		const before = await marketFor(x);
		await database.db
			.delete(compPointSightings)
			.where(eq(compPointSightings.userSub, "user-b"));
		const points = await pointsOf(x);
		expect(points).toHaveLength(3);
		expect(Math.max(...points.map((p) => p.seenByUsers))).toBe(3);
		expect(await userCount(x)).toBe(3);
		expect(await marketFor(x)).toEqual(before);
	});

	test("market.pooled-buckets: 3 levels.fyi Comp Points and no User points are shown", async () => {
		const y = await company("Company Y");
		for (const [i, base] of [140_000, 150_000, 160_000].entries())
			await sourcePoint(y, `y-${i}`, { baseMin: base, baseMax: base });
		const [bucket] = await marketFor(y);
		expect(bucket?.points).toBe(3);
		expect(bucket?.base).toEqual({
			median: 150_000,
			min: 140_000,
			max: 160_000,
		});
		expect(bucket?.total).toEqual({
			median: 150_000,
			min: 140_000,
			max: 160_000,
		});
		expect(bucket?.bonus).toBeNull();
	});

	test("market.k-threshold: 3 levels.fyi points and 1 User point from 1 User show 3 points; the User point is not used", async () => {
		const z = await company("Company Z");
		for (const i of [0, 1, 2]) await sourcePoint(z, `z-${i}`);
		await record("user-a", z, band([400_000, 400_000]));
		const [bucket] = await marketFor(z);
		expect(bucket?.points).toBe(3);
		expect(bucket?.base?.max).toBe(150_000);
	});

	test("market.k-threshold: buckets under 3 eligible points are hidden; named only when not one User's alone", async () => {
		const w = await company("Company W");
		await sourcePoint(w, "w-0");
		await record("user-a", w, band([90_000, 90_000]), { level: "staff" });
		const page = await loadMarket(database.db, { companyId: w });
		expect(page.buckets).toEqual([]);
		expect(page.hidden).toEqual([
			{ company: "Company W", level: "senior", location: "london" },
		]);
		expect(page.hiddenSingleUser).toBe(0);
	});

	test("market.fx-gbp: a USD point dated 2026-03-02 uses that date's rate, and a point with no rate is left out", async () => {
		const u = await company("Company U");
		for (const i of [0, 1, 2])
			await sourcePoint(u, `u-${i}`, {
				currency: "USD",
				baseMin: 300_000,
				baseMax: 300_000,
				observedOn: "2026-03-02",
			});
		await sourcePoint(u, "u-chf", {
			currency: "CHF",
			baseMin: 999_000,
			baseMax: 999_000,
		});
		const [bucket] = await marketFor(u);
		expect(bucket?.points).toBe(3);
		expect(bucket?.base).toEqual({
			median: 237_000,
			min: 237_000,
			max: 237_000,
		});
		const stored = await pointsOf(u);
		expect(stored.filter((p) => p.currency === "USD")).toHaveLength(3);
	});

	test("market.fx-gbp: a recruiter's USD band keeps its currency and converts at its date", async () => {
		const v = await company("Company V");
		const usd: StatedPay = { ...band([300_000, 350_000]), currency: "usd" };
		for (const user of ["user-a", "user-b"])
			await record(user, v, usd, { observedOn: "2026-03-04" });
		// Keeps the point inside the 24-month window whenever the test runs.
		await database.db
			.update(compPoints)
			.set({ lastSeenOn: RECENT })
			.where(eq(compPoints.companyId, v));
		await sourcePoint(v, "v-0", { baseMin: 200_000, baseMax: 200_000 });
		await sourcePoint(v, "v-1", { baseMin: 210_000, baseMax: 210_000 });
		const [point] = (await pointsOf(v)).filter(
			(p) => p.origin === "recruiter_mail",
		);
		expect(point?.currency).toBe("USD");
		expect(point?.baseMin).toBe(300_000);
		const [bucket] = await marketFor(v);
		expect(bucket?.points).toBe(3);
		// 325,000 USD at the 2026-03-02 rate (the latest on or before 2026-03-04).
		expect(bucket?.base?.max).toBe(256_750);
	});

	test("market.pooled-buckets: a Comp Point last seen more than 24 months ago leaves the Market", async () => {
		const o = await company("Company O");
		await sourcePoint(o, "o-0");
		await sourcePoint(o, "o-1");
		await sourcePoint(o, "o-old", {
			observedOn: daysAgo(800),
			lastSeenOn: daysAgo(800),
		});
		expect(await marketFor(o)).toEqual([]);
		await sourcePoint(o, "o-2");
		expect((await marketFor(o))[0]?.points).toBe(3);
	});

	test("an unknown level is '' in the bucket counter and the view", async () => {
		const n = await company("Company N");
		for (const user of ["user-a", "user-b"])
			for (const pay of BANDS) await record(user, n, pay, { level: null });
		expect(await userCount(n, "")).toBe(2);
		const [point] = await pointsOf(n);
		expect(point?.level).toBeNull();
		expect((await marketFor(n))[0]?.level).toBe("");
		const filtered = await loadMarket(database.db, {
			level: "",
			company: "company-n",
		});
		expect(filtered.buckets).toHaveLength(1);
	});

	test("getMarket filters: company by slug or name, level and location", async () => {
		const byName = await loadMarket(database.db, { company: "company x" });
		expect(byName.buckets.map((b) => b.company)).toEqual(["Company X"]);
		const byLevel = await loadMarket(database.db, {
			company: "company-x",
			level: "staff",
		});
		expect(byLevel.buckets).toEqual([]);
		const byLocation = await loadMarket(database.db, {
			company: "company-x",
			location: "london",
		});
		expect(byLocation.buckets).toHaveLength(1);
	});
});

describe.skipIf(!testAdminUrl)("Comp Point storage", () => {
	test("outcome.comp-point-rate: a base-only band stores the base and leaves the rest empty", async () => {
		const s = await company("Store Base");
		const result = await record("user-a", s, band([120_000, 140_000]));
		const [point] = await pointsOf(s);
		expect(point?.id).toBe(result?.compPointId ?? "");
		expect(point).toMatchObject({
			origin: "recruiter_mail",
			currency: "GBP",
			baseMin: 120_000,
			baseMax: 140_000,
			bonusMin: null,
			totalMin: null,
			seenByUsers: 1,
		});
		expect(point?.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
	});

	test("outcome.comp-point-rate: a total-only band is a Comp Point too", async () => {
		const t = await company("Store Total");
		const pay: StatedPay = {
			currency: null,
			base: null,
			bonus: null,
			equity: null,
			total: { min: 250_000, max: 300_000 },
			text: "250-300k all in",
		};
		expect(await record("user-a", t, pay)).not.toBeNull();
		const [point] = await pointsOf(t);
		expect(point).toMatchObject({ totalMin: 250_000, totalMax: 300_000 });
	});

	test("pay that names no amount records nothing", async () => {
		const e = await company("Store Empty");
		const pay: StatedPay = {
			currency: "GBP",
			base: { min: null, max: null },
			bonus: null,
			equity: null,
			total: null,
			text: "competitive",
		};
		expect(await record("user-a", e, pay)).toBeNull();
		expect(await pointsOf(e)).toEqual([]);
		expect(await userCount(e)).toBeNull();
	});

	test("a rolled-back transaction records no point, sighting or count", async () => {
		const r = await company("Store Rollback");
		await expect(
			database.db.transaction(async (tx) => {
				await recordFromStatedPay(tx, {
					userSub: "user-a",
					companyId: r,
					level: "senior",
					locationBucket: "london",
					pay: band([100_000, 110_000]),
					observedOn: RECENT,
				});
				throw new Error("roll back");
			}),
		).rejects.toThrow("roll back");
		expect(await pointsOf(r)).toEqual([]);
		expect(await userCount(r)).toBeNull();
	});

	test("access.own-data-only: no Comp Point or bucket column names the User", async () => {
		const rows = await database.db.execute(sql`
			select table_name, column_name from information_schema.columns
			where table_name in ('comp_points', 'market_buckets')
			  and (column_name like '%sub%' or column_name like '%thread%' or column_name like '%recruiter%' or column_name like '%user%')`);
		expect(
			rows
				.map((row) => `${String(row.table_name)}.${String(row.column_name)}`)
				.sort(),
		).toEqual(["comp_points.seen_by_users", "market_buckets.user_count"]);
	});

	test("the seams record and read through the same code", async () => {
		const k = await company("Seam Co");
		const comp = createCompSeam();
		const market = createMarketSeam();
		for (const user of ["user-a", "user-b"])
			for (const pay of BANDS)
				await database.db.transaction((tx) =>
					comp.recordFromStatedPay(tx, {
						userSub: user,
						companyId: k,
						level: "staff",
						locationBucket: "london",
						pay,
						observedOn: RECENT,
					}),
				);
		const buckets = await market.bucketsForCompany(database.db, k);
		expect(buckets.map((b) => [b.company, b.level, b.points])).toEqual([
			["Seam Co", "staff", 3],
		]);
	});
});

describe.skipIf(!testAdminUrl)("Show my Floor", () => {
	test("profile.floor-private: loadMyFloor returns only the caller's own Floor", async () => {
		await database.db.insert(profiles).values([
			{ userSub: "floor-a", floorGbp: 215_000 },
			{ userSub: "floor-b", floorGbp: 180_000 },
		]);
		expect(await loadMyFloor(database.db, "floor-a")).toEqual({
			floorGbp: 215_000,
		});
		expect(await loadMyFloor(database.db, "floor-c")).toEqual({
			floorGbp: null,
		});
	});
});
