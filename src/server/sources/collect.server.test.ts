/**
 * The Job Source runs against the fixture HTTP fake (no live call): Roles
 * and Comp Points written, `job_source_runs` and `job_sources.last_*`
 * recorded, the stop rules, and the FX refresh.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { and, desc, eq, sql } from "drizzle-orm";

import {
	companies,
	compPoints,
	fxRates,
	type JobSourceSlug,
	jobSourceRuns,
	jobSources,
	roles,
} from "../db/schema.server";
import type { Clock } from "../externals/types";
import {
	createFixtureHttp,
	type HttpFixture,
} from "../fakes/fixture-http.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import {
	collectAts,
	collectCdio,
	collectHn,
	collectLevelsFyi,
	collectLinkedin,
	collectUkSurveys,
	missingDays,
	refreshFx,
	type SourceContext,
} from "./collect.server";
import { SURVEYS } from "./uk-surveys";

const NOW = new Date("2026-12-24T12:00:00Z");
const clock: Clock = { now: () => NOW };
const FIXTURES = `${import.meta.dir}/__fixtures__`;

let database: TestDb;

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("sources_collect_test");
});
afterAll(async () => {
	await database?.drop();
});

beforeEach(async () => {
	if (!testAdminUrl) return;
	await database.db.execute(
		sql`truncate roles, comp_points, job_source_runs, companies, fx_rates restart identity cascade`,
	);
	await database.db.update(jobSources).set({
		enabled: true,
		lastRunAt: null,
		lastStatus: null,
		lastError: null,
		lastCount: null,
	});
});

function context(entries: Record<string, HttpFixture | string> = {}) {
	const http = createFixtureHttp({ stateDir: null, entries, base: FIXTURES });
	const ctx: SourceContext = {
		db: database.db,
		http,
		clock,
		signal: new AbortController().signal,
		pause: async () => {},
	};
	return { ctx, calls: () => http.calls() };
}

async function addBoard(
	slug: string,
	displayName: string,
	atsType: "greenhouse" | "lever" | "ashby",
	atsId = slug,
) {
	const [row] = await database.db
		.insert(companies)
		.values({ slug, displayName, atsType, atsId })
		.returning();
	if (!row) throw new Error("no company");
	return row;
}

async function lastRun(slug: JobSourceSlug) {
	const [row] = await database.db
		.select({
			status: jobSourceRuns.status,
			requests: jobSourceRuns.requests,
			rolesUpserted: jobSourceRuns.rolesUpserted,
			pointsUpserted: jobSourceRuns.pointsUpserted,
			error: jobSourceRuns.error,
			finishedAt: jobSourceRuns.finishedAt,
		})
		.from(jobSourceRuns)
		.innerJoin(jobSources, eq(jobSources.id, jobSourceRuns.jobSourceId))
		.where(eq(jobSources.slug, slug))
		.orderBy(desc(jobSourceRuns.id))
		.limit(1);
	return row;
}

async function source(slug: JobSourceSlug) {
	const [row] = await database.db
		.select()
		.from(jobSources)
		.where(eq(jobSources.slug, slug));
	return row;
}

async function roleCount(slug: JobSourceSlug): Promise<number> {
	const [row] = await database.db
		.select({ n: sql<number>`count(*)::int` })
		.from(roles)
		.innerJoin(jobSources, eq(jobSources.id, roles.jobSourceId))
		.where(eq(jobSources.slug, slug));
	return row?.n ?? 0;
}

describe.skipIf(!testAdminUrl)("collect.ats", () => {
	test("jobs.sources: one GET per board; Roles upserted; a 404 board is not_found", async () => {
		await addBoard("monzo", "Monzo", "greenhouse");
		await addBoard("examplecorp", "Examplecorp", "greenhouse");
		const mistral = await addBoard("mistral", "Mistral", "lever");
		await addBoard("replit", "Replit", "ashby");
		const { ctx, calls } = context();
		await collectAts(ctx);

		expect(calls()).toHaveLength(4);
		expect(await lastRun("greenhouse")).toMatchObject({
			status: "ok",
			requests: 2,
			rolesUpserted: 66,
		});
		expect(await roleCount("greenhouse")).toBe(66);
		expect(await lastRun("lever")).toMatchObject({ status: "ok", requests: 1 });
		const [board] = await database.db
			.select({ status: companies.boardStatus })
			.from(companies)
			.where(eq(companies.id, mistral.id));
		expect(board?.status).toBe("not_found");
		expect(await lastRun("ashby")).toMatchObject({
			status: "ok",
			rolesUpserted: 31,
		});
		expect(await source("greenhouse")).toMatchObject({
			lastStatus: "ok",
			lastCount: 66,
		});

		const [role] = await database.db
			.select()
			.from(roles)
			.where(eq(roles.externalId, "9100001"));
		expect(role).toMatchObject({
			title: "Senior Backend Engineer",
			location: "London, UK",
			locationBucket: "london",
			level: "senior",
			applyUrl: "https://job-boards.greenhouse.io/examplecorp/jobs/9100001",
		});
		expect(role?.dedupKey).toHaveLength(16);
	});

	test("jobs.sources: a second run updates in place, keeping first_seen_at", async () => {
		await addBoard("examplecorp", "Examplecorp", "greenhouse");
		await collectAts(context().ctx);
		const later: Clock = { now: () => new Date("2026-12-25T12:00:00Z") };
		const { ctx } = context();
		await collectAts({ ...ctx, clock: later });
		const rows = await database.db.select().from(roles);
		expect(rows).toHaveLength(3);
		expect(rows.every((r) => r.firstSeenAt.getTime() === NOW.getTime())).toBe(
			true,
		);
		expect(
			rows.every((r) => r.lastSeenAt.toISOString().startsWith("2026-12-25")),
		).toBe(true);
	});

	test("jobs.sources: a 429 ends the Greenhouse run as blocked", async () => {
		await addBoard("examplecorp", "Examplecorp", "greenhouse");
		const { ctx } = context({
			"https://boards-api.greenhouse.io/v1/boards/examplecorp/jobs?content=true":
				{
					status: 429,
					body: "slow down",
				},
		});
		await collectAts(ctx);
		expect(await lastRun("greenhouse")).toMatchObject({
			status: "blocked",
			requests: 1,
			error: "HTTP 429 from boards-api.greenhouse.io",
		});
		expect(await source("greenhouse")).toMatchObject({ lastStatus: "blocked" });
	});

	test("jobs.sources: a turned-off Job Source ends at once with skipped", async () => {
		await addBoard("examplecorp", "Examplecorp", "greenhouse");
		await database.db
			.update(jobSources)
			.set({ enabled: false })
			.where(eq(jobSources.slug, "greenhouse"));
		const { ctx, calls } = context();
		await collectAts(ctx);
		expect(calls()).toHaveLength(0);
		expect(await lastRun("greenhouse")).toMatchObject({
			status: "skipped",
			requests: 0,
		});
		expect((await lastRun("greenhouse"))?.finishedAt).not.toBeNull();
		expect(await source("greenhouse")).toMatchObject({ lastStatus: null });
	});
});

describe.skipIf(!testAdminUrl)("collect.hn", () => {
	test("jobs.sources: two GETs; the December thread's comments become Roles", async () => {
		const { ctx, calls } = context();
		await collectHn(ctx);
		expect(calls().map((c) => c.url)).toEqual([
			"https://hn.algolia.com/api/v1/search_by_date?tags=author_whoishiring%2Cstory&query=who+is+hiring&hitsPerPage=5",
			"https://hn.algolia.com/api/v1/items/50716606",
		]);
		const run = await lastRun("hn");
		expect(run).toMatchObject({ status: "ok", requests: 2 });
		expect(run?.rolesUpserted).toBe(await roleCount("hn"));
		expect(run?.rolesUpserted).toBeGreaterThan(200);
		const [tasig] = await database.db
			.select({ slug: companies.slug })
			.from(roles)
			.innerJoin(companies, eq(companies.id, roles.companyId))
			.where(eq(roles.externalId, "50716612"));
		expect(tasig?.slug).toBe("tasig");
	});
});

describe.skipIf(!testAdminUrl)("collect.linkedin_guest", () => {
	test("jobs.sources: 4 search terms, first page each, browser User-Agent", async () => {
		const { ctx, calls } = context();
		await collectLinkedin(ctx);
		expect(calls()).toHaveLength(4);
		expect(await lastRun("linkedin_guest")).toMatchObject({
			status: "ok",
			requests: 4,
			rolesUpserted: 10,
		});
	});

	test("jobs.sources: the first answer that is not a page ends the run as blocked", async () => {
		const { ctx, calls } = context({
			"https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=software+engineer&location=London%2C+United+Kingdom&distance=50&f_TPR=r604800&start=0":
				{ status: 999, body: "" },
		});
		await collectLinkedin(ctx);
		expect(calls()).toHaveLength(1);
		expect(await lastRun("linkedin_guest")).toMatchObject({
			status: "blocked",
			requests: 1,
			rolesUpserted: 0,
		});
	});
});

describe.skipIf(!testAdminUrl)("collect.levels_fyi", () => {
	test("market.pooled-buckets: 6 families per board company; 404s skipped; Comp Points upserted", async () => {
		const monzo = await addBoard("monzo", "Monzo", "greenhouse");
		const { ctx, calls } = context();
		await collectLevelsFyi(ctx);
		expect(calls()).toHaveLength(6);
		expect(await lastRun("levels_fyi")).toMatchObject({
			status: "ok",
			requests: 6,
			pointsUpserted: 5,
		});
		const points = await database.db
			.select()
			.from(compPoints)
			.where(eq(compPoints.companyId, monzo.id));
		expect(points).toHaveLength(5);
		const l5 = points.find(
			(p) => p.externalKey === "monzo:software-engineer:l5",
		);
		expect(l5).toMatchObject({
			origin: "job_source",
			level: "senior",
			locationBucket: "london",
			currency: "GBP",
			totalMin: 176466,
			totalMax: 176466,
			observedOn: "2026-12-24",
			lastSeenOn: "2026-12-24",
		});
		// A second run updates the same rows in place.
		await collectLevelsFyi(context().ctx);
		expect(await database.db.select().from(compPoints)).toHaveLength(5);
	});

	test("jobs.sources: against a 202 it makes exactly 1 request and records blocked", async () => {
		await addBoard("monzo", "Monzo", "greenhouse");
		await addBoard("stripe", "Stripe", "greenhouse");
		const { ctx, calls } = context({
			"https://www.levels.fyi/companies/monzo/salaries/software-engineer.md": {
				status: 202,
				body: "",
			},
		});
		await collectLevelsFyi(ctx);
		expect(calls()).toHaveLength(1);
		expect(await lastRun("levels_fyi")).toMatchObject({
			status: "blocked",
			requests: 1,
			pointsUpserted: 0,
			error: "HTTP 202 from www.levels.fyi",
		});
		expect(await source("levels_fyi")).toMatchObject({
			lastStatus: "blocked",
			lastCount: 0,
		});
	});
});

describe.skipIf(!testAdminUrl)("collect.uk_surveys", () => {
	test("market.pooled-buckets: the 2026 addresses answer 404 (recorded): both runs failed", async () => {
		const { ctx, calls } = context();
		await collectUkSurveys(ctx);
		expect(calls()).toHaveLength(2);
		expect(await lastRun("uk_robert_walters")).toMatchObject({
			status: "failed",
			requests: 1,
		});
		expect(await lastRun("uk_hays")).toMatchObject({ status: "failed" });
	});

	test("market.pooled-buckets: a survey PDF becomes base-pay Comp Points under Industry Benchmark", async () => {
		const pdf = { file: "survey-table.pdf", contentType: "application/pdf" };
		const { ctx } = context({
			[SURVEYS[0].url]: pdf,
			[SURVEYS[1].url]: pdf,
		});
		await collectUkSurveys(ctx);
		expect(await lastRun("uk_robert_walters")).toMatchObject({
			status: "ok",
			pointsUpserted: 10,
		});
		expect(await lastRun("uk_hays")).toMatchObject({
			status: "ok",
			pointsUpserted: 10,
		});
		const [benchmark] = await database.db
			.select()
			.from(companies)
			.where(eq(companies.slug, "industry-benchmark"));
		expect(benchmark?.displayName).toBe("Industry Benchmark");
		expect(await database.db.select().from(compPoints)).toHaveLength(20);
	});

	test("market.pooled-buckets: a refusal ends the job before the second survey", async () => {
		const { ctx, calls } = context({
			[SURVEYS[0].url]: { status: 403, body: "" },
		});
		await collectUkSurveys(ctx);
		expect(calls()).toHaveLength(1);
		expect(await lastRun("uk_robert_walters")).toMatchObject({
			status: "blocked",
		});
		expect(await lastRun("uk_hays")).toBeUndefined();
	});
});

describe.skipIf(!testAdminUrl)("cdio.notification", () => {
	test("jobs.sources: diff lines become Roles under changedetection, once", async () => {
		const notification = {
			watch: "4f5e6d7c-0000-4000-8000-000000000001",
			url: "https://www.janestreet.com/join-jane-street/positions/",
			title: "Jane Street",
			diffAdded: "Software Engineer, London\nOPEN ROLES\nQuant Trader London\n",
		};
		await collectCdio(context().ctx, notification);
		await collectCdio(context().ctx, notification);
		expect(await roleCount("changedetection")).toBe(2);
		expect(await lastRun("changedetection")).toMatchObject({
			status: "ok",
			rolesUpserted: 2,
		});
		const rows = await database.db
			.select({ title: roles.title, slug: companies.slug })
			.from(roles)
			.innerJoin(companies, eq(companies.id, roles.companyId));
		expect(rows.map((r) => r.slug)).toEqual(["jane-street", "jane-street"]);
	});
});

describe.skipIf(!testAdminUrl)("fx.refresh", () => {
	test("market.fx-gbp: one Frankfurter GET per missing day, stored as GBP per unit", async () => {
		await database.db
			.insert(fxRates)
			.values({ date: "2026-12-23", currency: "USD", gbpRate: 0.78 });
		const { ctx, calls } = context();
		await refreshFx(ctx);
		expect(calls().map((c) => c.url)).toEqual([
			"https://api.frankfurter.dev/v1/2026-12-24?base=GBP",
		]);
		const rows = await database.db
			.select()
			.from(fxRates)
			.where(and(eq(fxRates.date, "2026-12-24"), eq(fxRates.currency, "USD")));
		expect(rows[0]?.gbpRate).toBeCloseTo(1 / 1.2775, 8);
		// Up to date: no request.
		const again = context();
		await refreshFx(again.ctx);
		expect(again.calls()).toHaveLength(0);
	});

	test("market.fx-gbp: the missing days, at most 10", () => {
		expect(missingDays("2026-12-23", "2026-12-24")).toEqual(["2026-12-24"]);
		expect(missingDays(null, "2026-12-24")).toEqual(["2026-12-24"]);
		expect(missingDays("2026-12-24", "2026-12-24")).toEqual([]);
		const many = missingDays("2026-11-01", "2026-12-24");
		expect(many).toHaveLength(10);
		expect(many.at(-1)).toBe("2026-12-24");
	});
});
