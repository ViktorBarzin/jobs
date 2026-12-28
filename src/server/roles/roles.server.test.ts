/**
 * The Roles catalogue as Users see it: one row per dedup key, filtered and
 * ranked by the Profile, the same rows for every User, pay in GBP, Add
 * company, the Digest seam and the blocked Job Source notice.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { eq, sql } from "drizzle-orm";

import {
	companies,
	fxRates,
	jobSourceRuns,
	jobSources,
	profiles,
	roles,
} from "../db/schema.server";
import type { Clock } from "../externals/types";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { matchPlaces } from "../places/match";
import { loadPlaceIndex } from "../places/match.server";
import {
	collectAts,
	collectHn,
	type SourceContext,
} from "../sources/collect.server";
import { makeDedupKey } from "../sources/dedup";
import { createRolesSeam } from "../sources/seam.server";
import { addCompanyBoard, listRolesFor, sourceNotices } from "./roles.server";

const NOW = new Date("2026-12-24T12:00:00Z");
const clock: Clock = { now: () => NOW };
const FIXTURES = `${import.meta.dir}/../sources/__fixtures__/http`;

let database: TestDb;

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("roles_catalogue_test");
});
afterAll(async () => {
	await database?.drop();
});
beforeEach(async () => {
	if (!testAdminUrl) return;
	await database.db.execute(
		sql`truncate roles, job_source_runs, companies, fx_rates, profiles restart identity cascade`,
	);
});

function context(): SourceContext {
	return {
		db: database.db,
		http: createFixtureHttp({
			stateDir: null,
			base: FIXTURES,
			entries: {
				"https://hn.algolia.com/api/v1/search_by_date?tags=author_whoishiring%2Cstory&query=who+is+hiring&hitsPerPage=5":
					"hn-search-examplecorp.json",
				"https://hn.algolia.com/api/v1/items/90000001":
					"hn-item-examplecorp.json",
			},
		}),
		clock,
		signal: new AbortController().signal,
		pause: async () => {},
	};
}

const LONDON = "city:2643743";

async function profile(
	sub: string,
	level: string | null,
	targetPlaces: string[] = [],
	stack: string[] = [],
) {
	await database.db
		.insert(profiles)
		.values({ userSub: sub, level, targetPlaces, stack });
}

/** A Role written straight to the table, for ranking cases, matched to its Places as at ingest. */
async function seedRole(input: {
	company: string;
	title: string;
	location: string;
	level: string;
	remote?: "remote" | "hybrid" | "onsite" | null;
	daysAgo?: number;
	pay?: { min: number; max: number; currency: string };
	description?: string;
}) {
	const slug = input.company.toLowerCase().replace(/[^a-z0-9]+/g, "-");
	await database.db
		.insert(companies)
		.values({ slug, displayName: input.company })
		.onConflictDoNothing();
	const [company] = await database.db
		.select()
		.from(companies)
		.where(eq(companies.slug, slug));
	const [source] = await database.db
		.select()
		.from(jobSources)
		.where(eq(jobSources.slug, "greenhouse"));
	if (!company || !source) throw new Error("seed");
	const seen = new Date(NOW.getTime() - (input.daysAgo ?? 0) * 86_400_000);
	await database.db.insert(roles).values({
		companyId: company.id,
		jobSourceId: source.id,
		externalId: `${slug}-${input.title}-${input.location}`,
		title: input.title,
		location: input.location,
		remotePolicy: input.remote ?? null,
		placeIds: matchPlaces(
			await loadPlaceIndex(database.db),
			input.location,
			input.remote ?? null,
		),
		level: input.level,
		applyUrl: `https://jobs.example/${slug}/${encodeURIComponent(input.title)}`,
		description: input.description ?? null,
		payMin: input.pay?.min ?? null,
		payMax: input.pay?.max ?? null,
		payCurrency: input.pay?.currency ?? null,
		dedupKey: makeDedupKey(slug, input.title, input.location),
		firstSeenAt: seen,
		lastSeenAt: seen,
	});
}

describe.skipIf(!testAdminUrl)("listJobs", () => {
	test("jobs.dedupe: a Role in both the Greenhouse and HN fixtures appears once", async () => {
		await database.db.insert(companies).values({
			slug: "examplecorp",
			displayName: "Examplecorp",
			atsType: "greenhouse",
			atsId: "examplecorp",
		});
		await collectAts(context());
		await collectHn(context());
		const raw = await database.db
			.select({ id: roles.id })
			.from(roles)
			.where(sql`${roles.title} ilike '%backend engineer%'`);
		expect(raw).toHaveLength(2);

		const page = await listRolesFor(database.db, "user-a", { locations: [] });
		const backend = page.roles.filter((r) => /backend engineer/i.test(r.title));
		expect(backend).toHaveLength(1);
		// Neither states pay, so the earlier seen row stays: Greenhouse ran first.
		expect(backend[0]?.source).toBe("greenhouse");
		expect(page.roles.map((r) => r.title).sort()).toEqual([
			"Senior Backend Engineer",
			"Senior Data Engineer",
			"Site Reliability Engineer (Remote)",
			"Staff Platform Engineer",
		]);
	});

	test("jobs.dedupe: the row that states pay wins", async () => {
		await seedRole({
			company: "Acme",
			title: "Backend Engineer",
			location: "London",
			level: "mid",
			daysAgo: 3,
		});
		await seedRole({
			company: "Acme",
			title: "Senior Backend Engineer",
			location: "London, UK",
			level: "senior",
			daysAgo: 1,
			pay: { min: 120000, max: 140000, currency: "GBP" },
		});
		const page = await listRolesFor(database.db, "u", { locations: [] });
		expect(page.roles).toHaveLength(1);
		expect(page.roles[0]?.pay).toEqual({
			min: 120000,
			max: 140000,
			currency: "GBP",
			gbpMin: 120000,
			gbpMax: 140000,
		});
	});

	test("jobs.rank-by-profile, jobs.place-match: senior + London sees London senior Roles first; Berlin and remote Roles are filtered out", async () => {
		await profile("viktor", "senior", [LONDON], ["kubernetes"]);
		await seedRole({
			company: "Helix",
			title: "Staff Engineer",
			location: "London",
			level: "staff",
			daysAgo: 0,
		});
		await seedRole({
			company: "Wave",
			title: "Senior Engineer",
			location: "London",
			level: "senior",
			daysAgo: 5,
		});
		await seedRole({
			company: "Kite",
			title: "Senior Platform Engineer",
			location: "London",
			level: "senior",
			daysAgo: 6,
			description: "Kubernetes everywhere",
		});
		await seedRole({
			company: "Berlin Co",
			title: "Senior Engineer",
			location: "Berlin",
			level: "senior",
		});
		await seedRole({
			company: "Remote Co",
			title: "Engineer",
			location: "Remote",
			level: "mid",
			remote: "remote",
			daysAgo: 1,
		});
		await seedRole({
			company: "Grad Co",
			title: "Graduate Engineer",
			location: "London",
			level: "entry",
			daysAgo: 0,
		});

		const page = await listRolesFor(database.db, "viktor", {});
		expect(page.roles.map((r) => r.company)).toEqual([
			// Level distance 0; stack overlap breaks the tie, then newest.
			"Kite",
			"Wave",
			// Distance 20 (staff), newest first.
			"Helix",
			// Distance 40.
			"Grad Co",
		]);

		const everywhere = await listRolesFor(database.db, "viktor", {
			locations: [],
		});
		expect(everywhere.roles.map((r) => r.company)).toContain("Berlin Co");
		const staff = await listRolesFor(database.db, "viktor", {
			levels: ["staff"],
		});
		expect(staff.roles.map((r) => r.company)).toEqual(["Helix"]);
		const remote = await listRolesFor(database.db, "viktor", {
			remoteOnly: true,
			locations: [],
		});
		expect(remote.roles.map((r) => r.company)).toEqual(["Remote Co"]);
		const search = await listRolesFor(database.db, "viktor", { q: "platform" });
		expect(search.roles.map((r) => r.company)).toEqual(["Kite"]);
		const byCompany = await listRolesFor(database.db, "viktor", { q: "helix" });
		expect(byCompany.roles.map((r) => r.company)).toEqual(["Helix"]);
	});

	test("jobs.place-match (US1 scenario 15): with targets Zurich and Remote, Switzerland, office or hybrid Roles in Zurich and remote Roles open to Switzerland match, however spelled; Roles with no Place do not", async () => {
		await profile("zurich", "senior", ["city:2657896", "remote:CH"]);
		const seeds: [string, string, "remote" | "hybrid" | null][] = [
			["Umlaut", "Zürich", null],
			["Coded", "Zurich, CH", "hybrid"],
			["Swiss Remote", "Remote (Switzerland)", "remote"],
			["Emea Remote", "Remote - EMEA", "remote"],
			["Anywhere", "Remote", "remote"],
			["Geneva Co", "Geneva, Switzerland", null],
			["German Remote", "Remote (Germany)", "remote"],
			["Swiss Country", "Switzerland", null],
			["Hybrid Only", "Hybrid", "hybrid"],
			["Distributed Co", "Distributed", null],
			["Blank", "", null],
		];
		for (const [company, location, remote] of seeds)
			await seedRole({
				company,
				title: "Senior Engineer",
				location,
				level: "senior",
				remote,
			});
		const page = await listRolesFor(database.db, "zurich", {});
		expect(page.roles.map((r) => r.company).sort()).toEqual(
			["Anywhere", "Coded", "Emea Remote", "Swiss Remote", "Umlaut"].sort(),
		);
	});

	test("jobs.place-match: a country target takes office Roles in any of its cities, not remote ones; an explicit filter uses the same Places; an unmatched Role matches nothing", async () => {
		await profile("us", "senior", ["country:US"]);
		const seeds: [string, string, "remote" | null][] = [
			["Nyc", "New York, NY", null],
			["Menlo", "US-CA-Menlo Park", null],
			["Us Remote", "Remote, US", "remote"],
			["London Co", "London", null],
		];
		for (const [company, location, remote] of seeds)
			await seedRole({
				company,
				title: "Senior Engineer",
				location,
				level: "senior",
				remote,
			});
		await seedRole({
			company: "Unmatched",
			title: "Senior Engineer",
			location: "New York, NY",
			level: "senior",
		});
		await database.db.execute(
			sql`update roles set place_ids = null where company_id = (select id from companies where slug = 'unmatched')`,
		);
		const page = await listRolesFor(database.db, "us", {});
		expect(page.roles.map((r) => r.company).sort()).toEqual(["Menlo", "Nyc"]);
		const remoteUs = await listRolesFor(database.db, "us", {
			locations: ["remote:US"],
		});
		expect(remoteUs.roles.map((r) => r.company)).toEqual(["Us Remote"]);
		const london = await listRolesFor(database.db, "us", {
			locations: [LONDON, "city:5128581"],
		});
		expect(london.roles.map((r) => r.company).sort()).toEqual([
			"London Co",
			"Nyc",
		]);
	});

	test("jobs.shared-catalogue: every User reads the same Roles; a User with no Profile sees all, newest first", async () => {
		await profile("a", "senior", [LONDON]);
		await seedRole({
			company: "Wave",
			title: "Senior Engineer",
			location: "London",
			level: "senior",
			daysAgo: 2,
		});
		await seedRole({
			company: "Berlin Co",
			title: "Engineer",
			location: "Berlin",
			level: "mid",
			daysAgo: 1,
		});
		const a = await listRolesFor(database.db, "a", { locations: [] });
		const b = await listRolesFor(database.db, "b", {});
		expect(b.roles.map((r) => r.company)).toEqual(["Berlin Co", "Wave"]);
		expect(new Set(a.roles.map((r) => r.id))).toEqual(
			new Set(b.roles.map((r) => r.id)),
		);
	});

	test("market.fx-gbp: pay converts to GBP at the rate of the Role's date, null with no rate", async () => {
		await database.db
			.insert(fxRates)
			.values({ date: "2026-12-24", currency: "USD", gbpRate: 0.8 });
		await seedRole({
			company: "Usa",
			title: "Engineer",
			location: "Remote",
			level: "mid",
			pay: { min: 200000, max: 250000, currency: "USD" },
		});
		await seedRole({
			company: "Chf",
			title: "Engineer",
			location: "Zurich",
			level: "mid",
			pay: { min: 150000, max: 150000, currency: "CHF" },
		});
		const page = await listRolesFor(database.db, "u", { locations: [] });
		const usa = page.roles.find((r) => r.company === "Usa");
		expect(usa?.pay).toMatchObject({
			currency: "USD",
			gbpMin: 160000,
			gbpMax: 200000,
		});
		const chf = page.roles.find((r) => r.company === "Chf");
		expect(chf?.pay).toMatchObject({
			currency: "CHF",
			gbpMin: null,
			gbpMax: null,
		});
		const paid = await listRolesFor(database.db, "u", {
			locations: [],
			withPayOnly: true,
		});
		expect(paid.roles).toHaveLength(2);
	});

	test("jobs.shared-catalogue: pages of 50 with a cursor", async () => {
		for (let i = 0; i < 55; i++)
			await seedRole({
				company: `Co ${i}`,
				title: "Engineer",
				location: "London",
				level: "mid",
				daysAgo: i,
			});
		const first = await listRolesFor(database.db, "u", {});
		expect(first.roles).toHaveLength(50);
		expect(first.nextCursor).toBe("50");
		const second = await listRolesFor(
			database.db,
			"u",
			{},
			first.nextCursor ?? "",
		);
		expect(second.roles).toHaveLength(5);
		expect(second.nextCursor).toBeNull();
	});
});

describe.skipIf(!testAdminUrl)("addCompany", () => {
	test("jobs.add-company: a Greenhouse board joins the collection list; a repeat is refused", async () => {
		const added = await addCompanyBoard(
			database.db,
			"user-a",
			"https://boards.greenhouse.io/examplecorp",
			null,
		);
		expect(added).toEqual({
			ok: true,
			company: expect.objectContaining({
				slug: "examplecorp",
				displayName: "Examplecorp",
				atsType: "greenhouse",
				atsId: "examplecorp",
			}),
		});
		const [row] = await database.db
			.select()
			.from(companies)
			.where(eq(companies.slug, "examplecorp"));
		expect(row?.addedBySub).toBe("user-a");
		expect(
			await addCompanyBoard(
				database.db,
				"user-b",
				"https://job-boards.greenhouse.io/examplecorp/jobs/1",
				null,
			),
		).toEqual({ ok: false, reason: "exists", company: "Examplecorp" });
		await collectAts(context());
		const page = await listRolesFor(database.db, "user-b", {});
		expect(page.roles.map((r) => r.company)).toEqual([
			"Examplecorp",
			"Examplecorp",
			"Examplecorp",
		]);
	});

	test("jobs.add-company: a company already known by name gets the board", async () => {
		await database.db
			.insert(companies)
			.values({ slug: "palantir", displayName: "Palantir" });
		const added = await addCompanyBoard(
			database.db,
			"u",
			"https://jobs.lever.co/palantir",
			null,
		);
		expect(added).toMatchObject({
			ok: true,
			company: { slug: "palantir", atsType: "lever" },
		});
		expect(await database.db.select().from(companies)).toHaveLength(1);
	});

	test("jobs.add-company: an unsupported address is refused with the supported boards", async () => {
		expect(
			await addCompanyBoard(
				database.db,
				"u",
				"https://www.examplecorp.com/careers",
				null,
			),
		).toEqual({
			ok: false,
			reason: "unsupported_board",
			supported: [
				"https://boards.greenhouse.io/<company>",
				"https://job-boards.greenhouse.io/<company>",
				"https://jobs.lever.co/<company>",
				"https://jobs.ashbyhq.com/<company>",
			],
		});
		expect(await database.db.select().from(companies)).toHaveLength(0);
	});
});

describe.skipIf(!testAdminUrl)("RolesSeam and notices", () => {
	test("jobs.rank-by-profile: the Digest gets Roles first seen since, filtered and ranked, at most limit", async () => {
		await profile("d", "senior", [LONDON]);
		await seedRole({
			company: "Old",
			title: "Senior Engineer",
			location: "London",
			level: "senior",
			daysAgo: 3,
		});
		await seedRole({
			company: "New",
			title: "Senior Engineer",
			location: "London",
			level: "senior",
			daysAgo: 0,
			pay: { min: 120000, max: 140000, currency: "GBP" },
		});
		await seedRole({
			company: "Berlin",
			title: "Senior Engineer",
			location: "Berlin",
			level: "senior",
			daysAgo: 0,
		});
		await seedRole({
			company: "Staffy",
			title: "Staff Engineer",
			location: "London",
			level: "staff",
			daysAgo: 0,
		});
		const items = await createRolesSeam().newMatchingRoles(
			database.db,
			"d",
			new Date(NOW.getTime() - 86_400_000),
			10,
		);
		expect(items.map((i) => [i.company, i.pay])).toEqual([
			["New", "£120k to £140k"],
			["Staffy", null],
		]);
		expect(
			await createRolesSeam().newMatchingRoles(
				database.db,
				"d",
				new Date(NOW.getTime() - 86_400_000),
				1,
			),
		).toHaveLength(1);
	});

	test("jobs.sources: a blocked Job Source shows since its first blocked run", async () => {
		const [levels] = await database.db
			.select()
			.from(jobSources)
			.where(eq(jobSources.slug, "levels_fyi"));
		if (!levels) throw new Error("no levels_fyi");
		await database.db.insert(jobSourceRuns).values([
			{
				jobSourceId: levels.id,
				startedAt: new Date("2026-11-08T05:30:00Z"),
				status: "ok",
			},
			{
				jobSourceId: levels.id,
				startedAt: new Date("2026-11-15T05:30:00Z"),
				status: "blocked",
			},
			{
				jobSourceId: levels.id,
				startedAt: new Date("2026-11-22T05:30:00Z"),
				status: "blocked",
			},
		]);
		await database.db
			.update(jobSources)
			.set({ lastStatus: "blocked" })
			.where(eq(jobSources.id, levels.id));
		expect(await sourceNotices(database.db)).toEqual([
			{
				slug: "levels_fyi",
				status: "blocked",
				since: new Date("2026-11-15T05:30:00Z"),
			},
		]);
		await database.db
			.update(jobSources)
			.set({ lastStatus: null })
			.where(eq(jobSources.id, levels.id));
	});
});
