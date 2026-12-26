/**
 * Account deletion on a real Postgres with the fixture Google (quickstart
 * Q13): every table is seeded by SQL; the fake Google records one revoke
 * with the Gmail refresh token; no row anywhere keeps the `sub`; both Comp
 * Points keep `seen_by_users` and the Market Bucket keeps `user_count`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { encryptSecret } from "../crypto.server";
import {
	createFixtureGoogle,
	readGoogleCalls,
} from "../fakes/fixture-google.server";
import { seedOnboarded, seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { deleteAccountData } from "./account.server";

let database: TestDb;
let client: Bun.SQL;
let stateDir: string;

const REFRESH_TOKEN = "1//fixture-refresh-token-zoe";

beforeAll(async () => {
	if (!testAdminUrl) return;
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x33).toString("base64");
	stateDir = mkdtempSync(join(tmpdir(), "jobs-account-"));
	database = await createTestDb("account_test");
	client = new Bun.SQL(database.url, { max: 1 });
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await client?.close();
	await database?.drop();
	rmSync(stateDir, { recursive: true, force: true });
	delete process.env.APP_ENCRYPTION_KEY;
});

/** auth_user, auth_account, auth_session, member_checks and access_requests for `sub`. */
async function identity(sub: string) {
	await client`
		insert into auth_user (id, name, email, email_verified, created_at, updated_at)
		values (${`u-${sub}`}, ${sub}, ${`${sub}@example.com`}, true, now(), now())`;
	await client`
		insert into auth_account (id, account_id, provider_id, user_id, created_at, updated_at)
		values (${`a-${sub}`}, ${sub}, 'authentik', ${`u-${sub}`}, now(), now())`;
	await client`
		insert into auth_session (id, expires_at, token, created_at, updated_at, user_id)
		values (${`s-${sub}`}, now() + interval '1 day', ${`t-${sub}`}, now(), now(), ${`u-${sub}`})`;
	await client`
		insert into member_checks (sub, username, member, admin, source, checked_at)
		values (${sub}, ${`${sub}@example.com`}, true, false, 'id_token', now())`;
	await client`
		insert into access_requests (sub, username, status) values (${sub}, ${sub}, 'approved')`;
}

/** Every per-user table filled for `sub`, two Comp Points (one shared with `other`). */
async function seedEverything(sub: string, other: string) {
	await identity(sub);
	await seedOnboarded(client, sub, { llm: "own" });
	const { threadId, mailboxId } = await seedThread(client, sub, {
		notify: false,
	});
	const gmailId = crypto.randomUUID();
	const secret = await encryptSecret(
		{ table: "mailboxes", column: "secret", rowId: gmailId, userSub: sub },
		REFRESH_TOKEN,
	);
	await client`
		insert into mailboxes (id, user_sub, kind, address, status, secret, google_account_hash)
		values (${gmailId}, ${sub}, 'gmail', ${`${sub}@gmail.example`}, 'connected',
			${Buffer.from(secret)}, ${"a".repeat(64)})`;
	await client`insert into google_grant_ledger (google_account_hash) values (${"a".repeat(64)})`;
	await client`insert into seen_messages (mailbox_id, message_key) values (${mailboxId}, 'm-1@example')`;
	await client`
		insert into company_research (user_sub, company_key, thread_id, report, backend, model, state)
		values (${sub}, 'helix-payments', ${threadId}, '## Pay bands', 'anthropic', 'claude-fixture', 'done')`;
	await client`
		insert into llm_usage (user_sub, purpose, backend, model, ok, latency_ms)
		values (${sub}, 'research', 'anthropic', 'claude-fixture', true, 10)`;
	await client`insert into digest_sends (user_sub, day, sent_at) values (${sub}, '2026-12-01', now())`;
	await client`
		insert into oauth_states (state, user_sub, code_verifier, history_months, expires_at)
		values (${`st-${sub}`}, ${sub}, 'verifier', 3, now() + interval '10 minutes')`;
	const [company] = (await client`
		insert into companies (slug, display_name, added_by_sub) values ('helix-payments', 'Helix Payments', ${sub})
		returning id`) as { id: number }[];
	// origin 'job_source': comp_points.origin is varchar(12) in migration 0001,
	// too short for 'recruiter_mail' (reported to the foundation).
	const points = (await client`
		insert into comp_points (origin, job_source_id, dedupe_key, company_id, level, location_bucket,
			currency, total_min, total_max, observed_on, last_seen_on, seen_by_users)
		select 'job_source', js.id, v.key, ${company?.id}, 'senior', 'london', 'GBP', v.lo, v.hi,
			'2026-12-01', '2026-12-01', v.seen
		from job_sources js,
			(values (${"1".repeat(64)}, 100000, 120000, 1), (${"2".repeat(64)}, 130000, 150000, 2)) as v(key, lo, hi, seen)
		where js.slug = 'recruiter_mail'
		returning id, seen_by_users`) as { id: string; seen_by_users: number }[];
	for (const point of points)
		await client`insert into comp_point_sightings (comp_point_id, user_sub) values (${point.id}, ${sub})`;
	const shared = points.find((p) => p.seen_by_users === 2);
	await client`insert into comp_point_sightings (comp_point_id, user_sub) values (${shared?.id ?? ""}, ${other})`;
	await client`
		insert into market_buckets (company_id, level, location_bucket, user_count)
		values (${company?.id}, 'senior', 'london', 2)`;
	await client`
		insert into setup_interviews (user_sub, state, rounds) values (${sub}, 'asking', '[]'::jsonb)`;
	const [key] = (await client`
		insert into api_keys (user_sub, name, kind, hash, hint)
		values (${sub}, 'laptop agent', 'full', ${sub.padEnd(64, "0")}, 'jobs_abcd')
		returning id`) as { id: string }[];
	await client`
		insert into api_rate_counts (bucket, minute, count)
		values (${`key:${key?.id}`}, date_trunc('minute', now()), 3),
			(${`sub:${sub}`}, date_trunc('minute', now()), 2),
			(${`sub:${other}`}, date_trunc('minute', now()), 1)`;
}

async function rateBuckets(): Promise<string[]> {
	const rows = (await client`
		select bucket from api_rate_counts order by bucket`) as {
		bucket: string;
	}[];
	return rows.map((r) => r.bucket);
}

async function rowsWithSub(sub: string): Promise<Record<string, number>> {
	const tables = (await client`
		select table_name from information_schema.columns
		where table_schema = 'public' and column_name = 'user_sub'
		order by table_name`) as { table_name: string }[];
	const counts: Record<string, number> = {};
	for (const { table_name } of tables) {
		const [row] = (await client.unsafe(
			`select count(*)::int as n from "${table_name}" where user_sub = $1`,
			[sub],
		)) as { n: number }[];
		counts[table_name] = row?.n ?? 0;
	}
	for (const [table, column] of [
		["member_checks", "sub"],
		["access_requests", "sub"],
		["auth_account", "account_id"],
		["companies", "added_by_sub"],
	] as const) {
		const [row] = (await client.unsafe(
			`select count(*)::int as n from "${table}" where "${column}" = $1`,
			[sub],
		)) as { n: number }[];
		counts[table] = row?.n ?? 0;
	}
	const [user] = (await client`
		select count(*)::int as n from auth_user where id = ${`u-${sub}`}`) as {
		n: number;
	}[];
	counts.auth_user = user?.n ?? 0;
	const [session] = (await client`
		select count(*)::int as n from auth_session where user_id = ${`u-${sub}`}`) as {
		n: number;
	}[];
	counts.auth_session = session?.n ?? 0;
	return counts;
}

describe.skipIf(!testAdminUrl)("account deletion", () => {
	test("account.delete: no row anywhere keeps the sub, and Google got one revoke with the refresh token", async () => {
		await identity("yan");
		await seedEverything("zoe", "yan");
		const before = await rowsWithSub("zoe");
		// Every per-user table was seeded, so the check below means something.
		for (const [table, n] of Object.entries(before))
			expect({ table, seeded: n > 0 }).toEqual({ table, seeded: true });

		const result = await deleteAccountData(
			database.db,
			createFixtureGoogle(stateDir),
			"zoe",
		);
		expect(result).toEqual({ revoked: 1, revokeFailed: 0 });
		const revokes = readGoogleCalls(stateDir).filter(
			(call) => call.type === "revoke",
		);
		expect(revokes).toEqual([
			{ at: expect.any(String), type: "revoke", token: REFRESH_TOKEN },
		]);
		const after = await rowsWithSub("zoe");
		for (const [table, n] of Object.entries(after))
			expect({ table, n }).toEqual({ table, n: 0 });
	});

	test("apikey.deleted-with-account: the User's keys, interviews and rate counts are gone; another User's count stays", async () => {
		expect(await rateBuckets()).toEqual(["sub:yan"]);
		const [left] = (await client`
			select
				(select count(*)::int from api_keys where user_sub = 'zoe') as keys,
				(select count(*)::int from setup_interviews where user_sub = 'zoe') as interviews`) as {
			keys: number;
			interviews: number;
		}[];
		expect(left).toEqual({ keys: 0, interviews: 0 });
	});

	test("account.delete-keeps-comp-points: both Comp Points stay with seen_by_users; the Market Bucket keeps user_count", async () => {
		const points = (await client`
			select seen_by_users from comp_points order by seen_by_users`) as {
			seen_by_users: number;
		}[];
		expect(points.map((p) => p.seen_by_users)).toEqual([1, 2]);
		const [bucket] = (await client`select user_count from market_buckets`) as {
			user_count: number;
		}[];
		expect(bucket?.user_count).toBe(2);
		const [company] = (await client`
			select added_by_sub from companies where slug = 'helix-payments'`) as {
			added_by_sub: string | null;
		}[];
		expect(company).toEqual({ added_by_sub: null });
		// The other User's sighting and identity are untouched.
		const [yan] = (await client`
			select count(*)::int as n from comp_point_sightings where user_sub = 'yan'`) as {
			n: number;
		}[];
		expect(yan?.n).toBe(1);
		const [ledger] = (await client`
			select count(*)::int as n from google_grant_ledger`) as { n: number }[];
		expect(ledger?.n).toBe(1);
	});

	test("mailbox.disconnect: a revoke that fails is logged and the deletion goes on", async () => {
		await identity("kai");
		await client`
			insert into mailboxes (user_sub, kind, address, status, secret)
			values ('kai', 'gmail', 'kai@gmail.example', 'connected', ${Buffer.from("not a ciphertext")})`;
		const result = await deleteAccountData(
			database.db,
			createFixtureGoogle(stateDir),
			"kai",
		);
		expect(result).toEqual({ revoked: 0, revokeFailed: 1 });
		const after = await rowsWithSub("kai");
		for (const [table, n] of Object.entries(after))
			expect({ table, n }).toEqual({ table, n: 0 });
	});
});
