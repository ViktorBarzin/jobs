/**
 * Company Research on a real Postgres with the fixture LLM (quickstart Q12):
 * two requests an hour apart make one LLM call, at 25 hours a new one; the
 * Admin's request runs on the house back end; another User's thread is a 404.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

import type { MarketBucketView } from "#/lib/market";
import { companyResearch, memberChecks } from "../db/schema.server";
import { createFixtureLlm, type FixtureLlm } from "../fakes/fixture-llm.server";
import { seedOnboarded, seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import type { MarketSeam } from "../seams";
import { NO_WEB_SEARCH_LINE } from "./prompts.server";
import {
	requestResearchFor,
	researchForThread,
	runResearch,
} from "./research.server";

let database: TestDb;
let client: Bun.SQL;
let stateDir: string;
let llm: FixtureLlm;
const sent: { name: string; data: unknown }[] = [];
const send: JobSender = {
	async send(name, data) {
		sent.push({ name, data });
		return crypto.randomUUID();
	},
};
const bucket: MarketBucketView = {
	company: "Helix Payments",
	level: "senior",
	location: "london",
	points: 4,
	base: { median: 105_000, min: 95_000, max: 120_000 },
	bonus: null,
	equity: null,
	total: { median: 121_000, min: 110_000, max: 140_000 },
};
const market: MarketSeam = { bucketsForCompany: async () => [bucket] };

const T0 = new Date("2026-12-01T09:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);

beforeAll(async () => {
	if (!testAdminUrl) return;
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x31).toString("base64");
	stateDir = mkdtempSync(join(tmpdir(), "jobs-research-"));
	database = await createTestDb("research_test");
	client = new Bun.SQL(database.url, { max: 1 });
	llm = createFixtureLlm({ db: database.db, stateDir });
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await client?.close();
	await database?.drop();
	rmSync(stateDir, { recursive: true, force: true });
	delete process.env.APP_ENCRYPTION_KEY;
});

async function requestAndRun(sub: string, threadId: string, now: Date) {
	const result = await requestResearchFor(
		{ db: database.db, llm, send, now },
		sub,
		threadId,
	);
	if (!result.cached)
		await runResearch({ db: database.db, llm, market, now }, result.id);
	return result;
}

describe.skipIf(!testAdminUrl)("Company Research", () => {
	test("research.cache-24h: two requests an hour apart make one LLM call; at 25 hours a new one", async () => {
		await seedOnboarded(client, "alice", { llm: "own" });
		await client`update profiles set floor_gbp = 234567 where user_sub = 'alice'`;
		const { threadId } = await seedThread(client, "alice", { notify: false });
		const [company] = (await client`
			insert into companies (slug, display_name) values ('helix-payments', 'Helix Payments')
			returning id`) as { id: number }[];
		await client`
			insert into roles (company_id, job_source_id, external_id, title, location, level, apply_url, dedup_key, last_seen_at)
			select ${company?.id}, js.id, 'r' || n, 'Platform Engineer', 'London', 'senior',
				'https://jobs.example/' || n, lpad(n::text, 16, '0'), ${T0}
			from job_sources js, generate_series(1, 3) n where js.slug = 'greenhouse'`;

		const first = await requestAndRun("alice", threadId, T0);
		expect(first.cached).toBe(false);
		expect(sent).toContainEqual({
			name: "research.run",
			data: { researchId: first.id },
		});
		const second = await requestAndRun("alice", threadId, at(1));
		expect(second).toEqual({ id: first.id, cached: true });
		expect(llm.calls().filter((c) => c.sub === "alice")).toHaveLength(1);

		const third = await requestAndRun("alice", threadId, at(25));
		expect(third.cached).toBe(false);
		expect(third.id).not.toBe(first.id);
		expect(llm.calls().filter((c) => c.sub === "alice")).toHaveLength(2);
	});

	test("research.on-demand: the report has Pay bands, Red flags and the no-web-search line, and no Floor", async () => {
		const [call] = llm.calls().filter((c) => c.sub === "alice");
		expect(call?.purpose).toBe("research");
		expect(call?.maxTokens).toBe(1500);
		expect(call?.backend).toBe("anthropic");
		expect(call?.user).toContain("Company: Helix Payments");
		expect(call?.user).toContain("Role: Senior Platform Engineer");
		expect(call?.user).toContain("median £105k");
		expect(call?.user).toContain("Open Roles Jobs lists for this company: 3");
		expect(call?.user).not.toContain("234");
		expect(call?.system).not.toContain("234");

		const [thread] = (await client`
			select id from recruiter_threads where user_sub = 'alice'`) as {
			id: string;
		}[];
		const view = await researchForThread(
			database.db,
			"alice",
			thread?.id ?? "",
		);
		expect(view.company).toBe("Helix Payments");
		expect(view.report?.state).toBe("done");
		expect(view.report?.markdown).toContain("## Pay bands");
		expect(view.report?.markdown).toContain("## Red flags");
		expect(view.report?.markdown).toContain(NO_WEB_SEARCH_LINE);
	});

	test("research.on-demand: the Admin's request runs on the house back end", async () => {
		await seedOnboarded(client, "admin-sub", { llm: "none" });
		await database.db.insert(memberChecks).values({
			sub: "admin-sub",
			username: "viktor",
			member: true,
			admin: true,
			source: "id_token",
			checkedAt: new Date(),
		});
		const { threadId } = await seedThread(client, "admin-sub", {
			notify: false,
			company: "Quartz Ledger",
		});
		const result = await requestAndRun("admin-sub", threadId, T0);
		const calls = llm.calls().filter((c) => c.sub === "admin-sub");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.backend).toBe("house");
		const [row] = await database.db
			.select()
			.from(companyResearch)
			.where(eq(companyResearch.id, result.id));
		expect(row?.backend).toBe("house");
		expect(row?.state).toBe("done");
	});

	test("access.own-data-only: another User's thread is a 404 and starts nothing", async () => {
		await seedOnboarded(client, "bob", { llm: "own" });
		const { threadId } = await seedThread(client, "alice", {
			notify: false,
			company: "Orbit Labs",
		});
		const before = sent.length;
		await expect(
			requestResearchFor(
				{ db: database.db, llm, send, now: T0 },
				"bob",
				threadId,
			),
		).rejects.toMatchObject({ status: 404 });
		await expect(
			researchForThread(database.db, "bob", threadId),
		).rejects.toMatchObject({ status: 404 });
		expect(sent.length).toBe(before);
	});

	test("research.on-demand: a User with no LLM Key is refused before any row or call", async () => {
		await seedOnboarded(client, "carol", { llm: "none" });
		const { threadId } = await seedThread(client, "carol", { notify: false });
		await expect(
			requestResearchFor(
				{ db: database.db, llm, send, now: T0 },
				"carol",
				threadId,
			),
		).rejects.toMatchObject({ status: 409 });
		const rows = await database.db
			.select()
			.from(companyResearch)
			.where(eq(companyResearch.userSub, "carol"));
		expect(rows).toHaveLength(0);
	});
});
