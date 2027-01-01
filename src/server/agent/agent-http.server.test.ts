/**
 * The agent API over HTTP (spec 003 plan steps 2 to 5): the BUILT server
 * (`bun run build` first) with a real Postgres (TEST_DATABASE_URL), the mock
 * Authentik signing real JWTs, and FAKE_EXTERNALS=fixtures, so no request
 * leaves the machine. Keys are rows inserted with `hashApiKey`.
 *
 * REST: keys and JWTs act as their User, bad keys are 401, the 121st
 * request is 429, each read answers what its server function answers,
 * another User's id is 404, a Read only key writes nothing, approve_draft
 * sends like the web. MCP: the SDK Client initializes, lists and calls.
 * No key reaches a log line.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
	type BuiltServer,
	CookieJar,
	follow,
	type MockAuthentik,
	type MockUser,
	startBuiltServer,
	startMockAuthentik,
} from "@viktorbarzin/auth/testing";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";

import { app } from "#/app.config";
import { loadAdminUsage } from "../account/admin-usage.server";
import { loadMarket } from "../comp/market.server";
import { apiKeys, drafts } from "../db/schema.server";
import { createFixtureClock, setFixtureClock } from "../fakes/clock.server";
import { seedOnboarded, seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import {
	checkDraftText,
	getThreadDetail,
	inboxPage,
} from "../inbox/inbox.server";
import { QUEUE_NAMES, queueSettings } from "../jobs/queues.server";
import { listMailboxViews } from "../mail/mailboxes.server";
import { loadMe } from "../me.server";
import { searchPlaces } from "../places/places.server";
import { getLlmKey } from "../profile/llm-key.server";
import { getOrCreateProfile } from "../profile/profile.server";
import { researchForThread } from "../research/research.server";
import { listJobSources } from "../roles/admin-sources.server";
import { listRolesFor, sourceNotices } from "../roles/roles.server";
import { generateApiKey, hashApiKey, hintOf } from "./api-key-format.server";
import { operations } from "./operations.server";
import { wire } from "./ops/core/answers.server";

const APP_DIR = resolve(import.meta.dir, "../../..");
const ENTRY = resolve(APP_DIR, ".output/server/index.mjs");
const ready = Boolean(testAdminUrl) && existsSync(ENTRY);
const TEST_KEY = Buffer.alloc(32, 0x3c).toString("base64");

let database: TestDb;
let sql: Bun.SQL;
let stateDir: string;
let mock: MockAuthentik;
let server: BuiltServer;
let boss: PgBoss;

interface Person {
	user: MockUser;
	jwt: string;
}
let alice: Person;
let bob: Person;
let carol: Person;
let admin: Person;
let aliceThread: { threadId: string; draftId: string; mailboxId: string };
let bobThread: { threadId: string; draftId: string; mailboxId: string };

/** Every key made here, for the log check at the end. */
const madeKeys: string[] = [];

async function makeKey(
	sub: string,
	options: {
		kind?: "full" | "read";
		expiresAt?: Date | null;
		revokedAt?: Date | null;
	} = {},
): Promise<string> {
	const key = generateApiKey();
	madeKeys.push(key);
	await database.db.insert(apiKeys).values({
		userSub: sub,
		name: "agent http test",
		kind: options.kind ?? "full",
		hash: hashApiKey(key),
		hint: hintOf(key),
		expiresAt: options.expiresAt ?? null,
		revokedAt: options.revokedAt ?? null,
	});
	return key;
}

async function person(username: string, groups: string[]): Promise<Person> {
	const user = mock.addUser({ username, groups });
	const jwt = await mock.mintAccessToken({
		sub: user.uid,
		preferred_username: user.username,
		groups: user.groups,
	});
	// A web sign-in, as a key's owner has made one, records the member_checks
	// row a key needs and the refresh token its 15-minute re-check uses.
	mock.session = null;
	mock.loginAs = username;
	const { response } = await follow(
		`${server.origin}/api/auth/start?return=%2F`,
		new CookieJar(),
		server.origin,
	);
	if (response.status >= 400)
		throw new Error(`${username}: web sign-in ${response.status}`);
	return { user, jwt };
}

function call(
	method: string,
	path: string,
	bearer: string | null,
	body?: unknown,
): Promise<Response> {
	return fetch(`${server.origin}${path}`, {
		method,
		redirect: "manual",
		headers: {
			...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function ok(res: Response): Promise<unknown> {
	const text = await res.text();
	if (res.status !== 200)
		throw new Error(`expected 200, got ${res.status}: ${text}`);
	return JSON.parse(text);
}

async function errorOf(
	res: Response,
): Promise<{ status: number; code: string }> {
	const body = (await res.json()) as { error: { code: string } };
	return { status: res.status, code: body.error.code };
}

beforeAll(async () => {
	if (!ready) return;
	process.env.APP_ENCRYPTION_KEY ??= TEST_KEY;
	const encryptionKey = process.env.APP_ENCRYPTION_KEY;
	database = await createTestDb("agent_http");
	sql = new Bun.SQL(database.url, { max: 2 });
	stateDir = mkdtempSync(join(tmpdir(), "jobs-agent-http-"));
	boss = new PgBoss({
		connectionString: database.url,
		schema: "pgboss",
		max: 2,
	});
	boss.on("error", () => {});
	await boss.start();
	for (const name of QUEUE_NAMES)
		await boss.createQueue(name, queueSettings(name));
	mock = await startMockAuthentik({
		clientId: app.slug,
		usersGroup: app.usersGroup,
	});
	server = await startBuiltServer({
		entry: ENTRY,
		cwd: APP_DIR,
		env: {
			DATABASE_URL: database.url,
			OIDC_DISCOVERY_URL: mock.discoveryUrl,
			OIDC_CLIENT_ID: mock.clientId,
			OIDC_CLIENT_SECRET: mock.clientSecret,
			BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
			AUTHENTIK_API_URL: mock.apiUrl,
			AUTHENTIK_APPROVER_TOKEN: mock.approverToken,
			SIGNUP_MODE: "open",
			APP_ENCRYPTION_KEY: encryptionKey,
			FAKE_EXTERNALS: "fixtures",
			FAKE_STATE_DIR: stateDir,
		},
		origin: (port) => ({ PUBLIC_ORIGINS: `http://127.0.0.1:${port}` }),
	});
	alice = await person("alice@example.com", [app.usersGroup]);
	bob = await person("bob@example.com", [app.usersGroup]);
	carol = await person("carol@example.com", [app.usersGroup]);
	admin = await person("admin@example.com", [app.usersGroup, app.adminsGroup]);
	for (const p of [alice, bob])
		await seedOnboarded(sql, p.user.uid, { llm: "own" });
	aliceThread = await seedThread(sql, alice.user.uid, { notify: false });
	bobThread = await seedThread(sql, bob.user.uid, {
		notify: false,
		company: "Bob's Bank",
	});
}, 90_000);

afterAll(async () => {
	if (!ready) return;
	await server?.stop();
	await mock?.stop();
	await boss?.stop({ graceful: false });
	await sql?.close();
	await database?.drop();
	rmSync(stateDir, { force: true, recursive: true });
});

describe.skipIf(!ready)("api.auth over REST", () => {
	test("api.auth: a key gets 200 from get_me with its User's sub", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		const me = (await ok(await call("GET", "/api/v1/me", key))) as {
			sub: string;
			username: string;
		};
		expect({ sub: me.sub, username: me.username }).toEqual({
			sub: alice.user.uid,
			username: alice.user.username,
		});
	});

	test("apikey.revoke: a revoked, expired or unknown key gets 401 invalid_api_key", async () => {
		const keys = [
			await makeKey(alice.user.uid, { revokedAt: new Date() }),
			await makeKey(alice.user.uid, {
				expiresAt: new Date("2020-01-01T00:00:00Z"),
			}),
			generateApiKey(),
		];
		for (const key of keys) {
			const res = await call("GET", "/api/v1/me", key);
			expect(await errorOf(res)).toEqual({
				status: 401,
				code: "invalid_api_key",
			});
		}
	});

	test("api.auth: a JWT acts as the same User as that User's key", async () => {
		const key = await makeKey(alice.user.uid);
		const byKey = await ok(await call("GET", "/api/v1/me", key));
		const byJwt = await ok(await call("GET", "/api/v1/me", alice.jwt));
		expect(byJwt).toEqual(byKey);
	});

	test("api.rate-limit: the 121st call of a key in a minute is 429 with Retry-After", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		// Every call in one fixed minute, 30 s in.
		setFixtureClock(stateDir, new Date("2027-01-12T10:00:30.000Z"));
		try {
			for (let i = 0; i < 120; i += 1) {
				const res = await call("GET", "/api/v1/me", key);
				expect(res.status).toBe(200);
				await res.body?.cancel();
			}
			const limited = await call("GET", "/api/v1/me", key);
			expect(limited.status).toBe(429);
			expect(limited.headers.get("retry-after")).toBe("30");
			expect((await errorOf(limited)).code).toBe("rate_limited");
			// Another key of the same User has its own count.
			const other = await makeKey(alice.user.uid, { kind: "read" });
			expect((await call("GET", "/api/v1/me", other)).status).toBe(200);
		} finally {
			setFixtureClock(stateDir, null);
		}
	});

	test("api.auth: a key in the query string is not read: 401 unauthorized", async () => {
		const key = await makeKey(alice.user.uid);
		for (const name of ["api_key", "access_token", "key", "token"]) {
			const res = await call("GET", `/api/v1/me?${name}=${key}`, null);
			const text = await res.text();
			expect(res.status).toBe(401);
			expect(text).not.toContain(key);
			expect(JSON.parse(text).error.code).toBe("unauthorized");
		}
	});

	test("api.rest: an unknown path is 404 and a known path with another method is 405", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		expect(await errorOf(await call("GET", "/api/v1/nothing", key))).toEqual({
			status: 404,
			code: "not_found",
		});
		const res = await call("POST", "/api/v1/me", key, {});
		expect(res.headers.get("allow")).toBe("GET");
		expect(await errorOf(res)).toEqual({
			status: 405,
			code: "method_not_allowed",
		});
	});

	test("api.rest: /api/v1/openapi.json is public and lists every operation", async () => {
		const res = await call("GET", "/api/v1/openapi.json", null);
		const doc = (await ok(res)) as {
			openapi: string;
			servers: { url: string }[];
			paths: Record<string, Record<string, { operationId: string }>>;
		};
		expect(doc.openapi).toBe("3.1.0");
		expect(doc.servers).toEqual([{ url: `${server.origin}/api/v1` }]);
		const ids = Object.values(doc.paths).flatMap((m) =>
			Object.values(m).map((o) => o.operationId),
		);
		expect(ids.sort()).toEqual(
			operations()
				.map((o) => o.name)
				.sort(),
		);
	});
});

describe.skipIf(!ready)("reads equal the web's answers", () => {
	test("outcome.web-parity: each core read operation equals its server function's answer for a seeded User", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		const adminKey = await makeKey(admin.user.uid, { kind: "read" });
		const sub = alice.user.uid;
		const db = database.db;
		const { threadId, draftId } = aliceThread;
		const user = { sub, username: alice.user.username, admin: false };
		const now = () => createFixtureClock(stateDir).now();
		const cases: {
			op: string;
			rest: () => Promise<Response>;
			web: () => Promise<unknown>;
		}[] = [
			{
				op: "get_me",
				rest: () => call("GET", "/api/v1/me", key),
				web: () => loadMe(db, user),
			},
			{
				op: "get_profile",
				rest: () => call("GET", "/api/v1/profile", key),
				web: () => getOrCreateProfile(db, sub),
			},
			{
				op: "get_llm_key",
				rest: () => call("GET", "/api/v1/llm-key", key),
				web: () => getLlmKey(db, sub),
			},
			{
				op: "list_mailboxes",
				rest: () => call("GET", "/api/v1/mailboxes", key),
				web: () => listMailboxViews(db, sub),
			},
			{
				op: "list_threads",
				rest: () => call("GET", "/api/v1/threads?view=waiting", key),
				web: () => inboxPage(db, sub, "waiting"),
			},
			{
				op: "get_thread",
				rest: () => call("GET", `/api/v1/threads/${threadId}`, key),
				web: () => getThreadDetail(db, sub, threadId),
			},
			{
				op: "check_draft",
				rest: () =>
					call("POST", `/api/v1/drafts/${draftId}/check`, key, {
						body: "Hi Priya, what is the band? I earn £150k.",
					}),
				web: () =>
					checkDraftText(
						db,
						sub,
						draftId,
						"Hi Priya, what is the band? I earn £150k.",
					),
			},
			{
				op: "get_research",
				rest: () => call("GET", `/api/v1/threads/${threadId}/research`, key),
				web: () => researchForThread(db, sub, threadId),
			},
			{
				op: "search_places",
				rest: () => call("GET", "/api/v1/places?q=zur", key),
				web: () => searchPlaces(db, "zur"),
			},
			{
				op: "list_roles",
				rest: () => call("GET", "/api/v1/roles", key),
				web: () => listRolesFor(db, sub, {}, undefined),
			},
			{
				op: "list_source_notices",
				rest: () => call("GET", "/api/v1/roles/notices", key),
				web: () => sourceNotices(db),
			},
			{
				op: "get_market",
				rest: () => call("GET", "/api/v1/market", key),
				web: () => loadMarket(db, {}),
			},
			{
				op: "admin_usage",
				rest: () => call("GET", "/api/v1/admin/usage?days=30", adminKey),
				web: () => loadAdminUsage(db, 30, now()),
			},
			{
				op: "admin_job_sources",
				rest: () => call("GET", "/api/v1/admin/sources", adminKey),
				web: () => listJobSources(db),
			},
		];
		const coreReads = operations()
			.filter(
				(op) =>
					op.scope === "read" &&
					!["get_brief", "get_interview", "list_api_keys"].includes(op.name),
			)
			.map((op) => op.name);
		expect(cases.map((c) => c.op).sort()).toEqual(coreReads.sort());
		for (const c of cases) {
			const answer = await ok(await c.rest());
			expect({ op: c.op, answer }).toEqual({
				op: c.op,
				answer: wire(await c.web()),
			});
		}
	});

	test("llm.no-key-no-mail: list_threads for a User with no LLM Key answers blocked, as the web does", async () => {
		const key = await makeKey(carol.user.uid, { kind: "read" });
		expect(
			await ok(await call("GET", "/api/v1/threads?view=all", key)),
		).toEqual({
			blocked: "no_llm_key",
		});
	});

	test("api.own-data-only: another User's thread, Draft or mailbox is 404 not_found and unchanged", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const { threadId, draftId, mailboxId } = bobThread;
		const before = await draftRow(draftId);
		const tries: [string, string, unknown][] = [
			["GET", `/api/v1/threads/${threadId}`, undefined],
			["GET", `/api/v1/threads/${threadId}/research`, undefined],
			["POST", `/api/v1/threads/${threadId}/research`, {}],
			["POST", `/api/v1/drafts/${draftId}/check`, { body: "hi" }],
			["POST", `/api/v1/drafts/${draftId}/approve`, {}],
			["POST", `/api/v1/drafts/${draftId}/ignore`, {}],
			["POST", `/api/v1/drafts/${draftId}/undo`, {}],
			["POST", `/api/v1/drafts/${draftId}/cancel-auto-probe`, {}],
			["DELETE", `/api/v1/mailboxes/${mailboxId}`, {}],
			["POST", `/api/v1/mailboxes/${mailboxId}/history-scan`, { months: 3 }],
		];
		for (const [method, path, body] of tries)
			expect({
				path,
				...(await errorOf(await call(method, path, key, body))),
			}).toEqual({
				path,
				status: 404,
				code: "not_found",
			});
		expect(await draftRow(draftId)).toEqual(before);
	});
});

async function draftRow(id: string) {
	const [row] = await database.db
		.select()
		.from(drafts)
		.where(eq(drafts.id, id));
	return row;
}

/** Every row a write could change, as JSON, for the read-only check. */
async function snapshot(): Promise<string> {
	const tables = [
		"profiles",
		"llm_keys",
		"mailboxes",
		"recruiter_threads",
		"drafts",
		"companies",
		"company_research",
		"member_checks",
		"setup_interviews",
	];
	const out: unknown[] = [];
	for (const table of tables)
		out.push(
			await sql.unsafe(
				`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`,
			),
		);
	out.push(
		await sql`select id, revoked_at from api_keys order by id`,
		await sql`select count(*)::int as n from pgboss.job`,
	);
	return JSON.stringify(out);
}

describe.skipIf(!ready)("writes", () => {
	test("api.read-only, outcome.read-only-writes-nothing: a Read only key gets 403 read_only_key on every write and no row changes", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		const ids: Record<string, string> = {
			id: aliceThread.mailboxId,
			draftId: aliceThread.draftId,
			threadId: aliceThread.threadId,
			slug: "hn",
		};
		const writes = operations().filter((op) => op.scope === "full");
		expect(writes.length).toBeGreaterThan(20);
		const before = await snapshot();
		for (const op of writes) {
			// Alice's own ids where she has them: the refusal is the key's kind, not a 404.
			const path = op.path.replace(
				/\{(\w+)\}/g,
				(_, name: string) => ids[name] ?? crypto.randomUUID(),
			);
			const res = await call(op.method, `/api/v1${path}`, key, {
				confirm: "delete my account",
			});
			expect({ op: op.name, ...(await errorOf(res)) }).toEqual({
				op: op.name,
				status: 403,
				code: "read_only_key",
			});
		}
		expect(await snapshot()).toBe(before);
	});

	test("api.approval, draft.approval-required: approve_draft with a Full key moves the Draft to sending like the web, and undo_draft takes it back", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const { draftId } = await seedThread(sql, alice.user.uid, {
			notify: false,
			company: "Approve Ltd",
		});
		const answer = (await ok(
			await call("POST", `/api/v1/drafts/${draftId}/approve`, key, {}),
		)) as { ok: boolean; undoUntil: string };
		expect(answer.ok).toBe(true);
		expect(Number.isNaN(Date.parse(answer.undoUntil))).toBe(false);
		const row = await draftRow(draftId);
		expect({ state: row?.state, sentBy: row?.sentBy }).toEqual({
			state: "sending",
			sentBy: "approval",
		});
		const jobs = await boss.findJobs("draft.send", { data: { draftId } });
		expect(jobs).toHaveLength(1);
		expect(
			await ok(await call("POST", `/api/v1/drafts/${draftId}/undo`, key, {})),
		).toEqual({ ok: true });
		expect((await draftRow(draftId))?.state).toBe("waiting");
	});

	test("api.full, draft.on-request: request_draft with a Full key answers draft_open while a Draft waits, then queues thread.draft once it is ignored", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const { threadId, draftId } = await seedThread(sql, alice.user.uid, {
			notify: false,
			company: "Ask Ltd",
		});
		const path = `/api/v1/threads/${threadId}/draft`;
		expect(await ok(await call("POST", path, key, { kind: "reply" }))).toEqual({
			ok: false,
			reason: "draft_open",
		});
		await ok(await call("POST", `/api/v1/drafts/${draftId}/ignore`, key, {}));
		expect(
			await ok(await call("POST", path, key, { kind: "decline" })),
		).toEqual({ ok: true });
		const jobs = await boss.findJobs("thread.draft", { data: { threadId } });
		expect(jobs.map((job) => job.data)).toEqual([
			{ threadId, kind: "decline" },
		]);
	});

	test("api.approval: approve_draft with an edited body refuses a number about the User, as the web does", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		await sql`update profiles set current_pay_gbp = 150000 where user_sub = ${alice.user.uid}`;
		const { draftId } = await seedThread(sql, alice.user.uid, {
			notify: false,
			company: "Edit Ltd",
		});
		const answer = await ok(
			await call("POST", `/api/v1/drafts/${draftId}/approve`, key, {
				body: "Hi Priya, I am on £150k now. What is the band?",
			}),
		);
		expect(answer).toMatchObject({ ok: false, reason: "numbers" });
		expect((await draftRow(draftId))?.state).toBe("waiting");
	});

	test("autoprobe.cancel: cancel_auto_probe with a Full key clears the schedule; the Draft waits for Approval", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const { draftId } = await seedThread(sql, alice.user.uid, {
			notify: false,
			company: "Probe Ltd",
		});
		await sql`update drafts set auto_send_at = now() + interval '1 hour' where id = ${draftId}`;
		const path = `/api/v1/drafts/${draftId}/cancel-auto-probe`;
		expect(await ok(await call("POST", path, key, {}))).toEqual({ ok: true });
		const row = await draftRow(draftId);
		expect({ state: row?.state, autoSendAt: row?.autoSendAt }).toEqual({
			state: "waiting",
			autoSendAt: null,
		});
		expect(await ok(await call("POST", path, key, {}))).toEqual({
			ok: false,
			reason: "not_scheduled",
		});
	});

	test("api.gmail-link: start_gmail_connect returns the start URL on the caller's origin", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		expect(
			await ok(
				await call("POST", "/api/v1/mailboxes/gmail", key, {
					historyMonths: 6,
				}),
			),
		).toEqual({
			url: `${server.origin}/api/mailboxes/google/start?historyMonths=6`,
		});
		expect(
			await ok(await call("POST", "/api/v1/mailboxes/gmail", key)),
		).toEqual({
			url: `${server.origin}/api/mailboxes/google/start?historyMonths=3`,
		});
	});

	test("api.rest: a bad input is 400 validation_error naming the field, not echoing it", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const res = await call("PUT", "/api/v1/digest", key, {
			enabled: "secret-value",
		});
		const text = await res.text();
		expect(res.status).toBe(400);
		expect(text).not.toContain("secret-value");
		const body = JSON.parse(text) as {
			error: { code: string; details: { path: string[] }[] };
		};
		expect(body.error.code).toBe("validation_error");
		expect(body.error.details.map((d) => d.path)).toEqual([["enabled"]]);
		const notJson = await fetch(`${server.origin}/api/v1/digest`, {
			method: "PUT",
			headers: { authorization: `Bearer ${key}` },
			body: "{not json",
		});
		expect(await errorOf(notJson)).toEqual({
			status: 400,
			code: "validation_error",
		});
	});

	test("api.full: a Full key writes as the web does: set_digest, then get_profile shows it", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		expect(
			await ok(await call("PUT", "/api/v1/digest", key, { enabled: false })),
		).toEqual({ ok: true });
		const profile = (await ok(await call("GET", "/api/v1/profile", key))) as {
			digestEnabled: boolean;
		};
		expect(profile.digestEnabled).toBe(false);
	});

	test("api.full, profile.probe-topics: a Full key sets the Probe Topics with save_profile as the web does; a refused own line saves nothing", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const profile = (await ok(
			await call("GET", "/api/v1/profile", key),
		)) as Record<string, unknown>;
		const topics = { ticked: ["visa", "team"], own: ["whether it is Rust"] };
		expect(
			await ok(
				await call("PUT", "/api/v1/profile", key, {
					...profile,
					probeTopics: topics,
				}),
			),
		).toEqual({ ok: true, missingTopics: [] });
		const stored = {
			ticked: ["pay_band", "team", "visa"],
			own: ["whether it is Rust"],
		};
		expect(
			(
				(await ok(await call("GET", "/api/v1/profile", key))) as {
					probeTopics: unknown;
				}
			).probeTopics,
		).toEqual(stored);
		expect(
			await ok(
				await call("PUT", "/api/v1/profile", key, {
					...profile,
					probeTopics: { ticked: [], own: ["is £5k usual?"] },
				}),
			),
		).toEqual({
			ok: false,
			refused: [{ index: 0, message: expect.stringContaining("Own line 1") }],
		});
		expect(
			(
				(await ok(await call("GET", "/api/v1/profile", key))) as {
					probeTopics: unknown;
				}
			).probeTopics,
		).toEqual(stored);
	});

	test("api.full, profile.location-search: save_profile refuses the old targetLocations field with a 400 that names targetPlaces, and saves nothing", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const profile = (await ok(
			await call("GET", "/api/v1/profile", key),
		)) as Record<string, unknown>;
		const res = await call("PUT", "/api/v1/profile", key, {
			...profile,
			targetPlaces: undefined,
			stack: ["Cobol"],
			targetLocations: ["London"],
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as {
			error: { code: string; details: { path: string[]; message: string }[] };
		};
		expect(body.error.code).toBe("validation_error");
		expect(body.error.details).toEqual([
			{
				path: ["targetLocations"],
				message: expect.stringContaining("targetPlaces"),
			},
		]);
		expect(
			(
				(await ok(await call("GET", "/api/v1/profile", key))) as {
					stack: unknown;
				}
			).stack,
		).toEqual(profile.stack);
	});

	test("api.full, profile.location-search: a Profile read with get_profile saves back unchanged through save_profile", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const before = (await ok(
			await call("GET", "/api/v1/profile", key),
		)) as Record<string, unknown>;
		await ok(
			await call("PUT", "/api/v1/profile", key, {
				...before,
				targetPlaces: ["city:2643743", "remote:any"],
			}),
		);
		const read = (await ok(
			await call("GET", "/api/v1/profile", key),
		)) as Record<string, unknown>;
		expect(read.targetPlaces).toEqual([
			expect.objectContaining({ id: "city:2643743" }),
			expect.objectContaining({ id: "remote:any" }),
		]);
		expect(
			await ok(await call("PUT", "/api/v1/profile", key, read)),
		).toMatchObject({ ok: true });
		expect(
			(
				(await ok(await call("GET", "/api/v1/profile", key))) as {
					targetPlaces: unknown;
				}
			).targetPlaces,
		).toEqual(read.targetPlaces);
	});

	test("access.single-admin: an Admin operation with a member's Full key is 403 forbidden", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		expect(
			await errorOf(await call("GET", "/api/v1/admin/usage?days=7", key)),
		).toEqual({ status: 403, code: "forbidden" });
		expect(
			await errorOf(await call("POST", "/api/v1/admin/rekey", key, {})),
		).toEqual({ status: 403, code: "forbidden" });
	});

	test("account.delete: delete_account needs the typed phrase; with it the account and its keys are gone", async () => {
		const key = await makeKey(carol.user.uid, { kind: "full" });
		for (const body of [undefined, {}, { confirm: "delete" }]) {
			const res = await call("DELETE", "/api/v1/account", key, body);
			expect(await errorOf(res)).toEqual({
				status: 400,
				code: "validation_error",
			});
		}
		expect((await call("GET", "/api/v1/me", key)).status).toBe(200);
		expect(
			await ok(
				await call("DELETE", "/api/v1/account", key, {
					confirm: "delete my account",
				}),
			),
		).toEqual({ deleted: true });
		expect(await errorOf(await call("GET", "/api/v1/me", key))).toEqual({
			status: 401,
			code: "invalid_api_key",
		});
		const left =
			await sql`select count(*)::int as n from api_keys where user_sub = ${carol.user.uid}`;
		expect(left).toEqual([{ n: 0 }]);
	});
});

async function mcpClient(key: string): Promise<Client> {
	const client = new Client({ name: "agent-http-test", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(
		new URL(`${server.origin}/api/mcp`),
		{ requestInit: { headers: { authorization: `Bearer ${key}` } } },
	);
	await client.connect(transport);
	return client;
}

describe.skipIf(!ready)("api.mcp over HTTP", () => {
	test("api.mcp: initialize, tools/list (a Read only key sees only reading tools) and tools/call list_threads", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		const client = await mcpClient(key);
		try {
			expect(client.getServerVersion()?.name).toBe("jobs");
			expect(client.getInstructions()).toContain("list_threads");
			const { tools } = await client.listTools();
			const reads = operations()
				.filter((op) => op.scope === "read" && !op.admin)
				.map((op) => op.name);
			expect(tools.map((t) => t.name).sort()).toEqual(reads.sort());
			for (const tool of tools)
				expect(tool.annotations?.readOnlyHint).toBe(true);
			const result = await client.callTool({
				name: "list_threads",
				arguments: { view: "waiting" },
			});
			expect(result.isError).toBeFalsy();
			const expected = wire(
				await inboxPage(database.db, alice.user.uid, "waiting"),
			);
			expect(result.structuredContent).toEqual({ result: expected });
			const [text] = result.content as { type: string; text: string }[];
			expect(JSON.parse(text?.text ?? "null")).toEqual({ result: expected });
		} finally {
			await client.close();
		}
	});

	test("api.read-only: a write tool called by name with a Read only key is an error naming read_only_key, and nothing changes", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		const client = await mcpClient(key);
		const { draftId } = aliceThread;
		const before = await draftRow(draftId);
		try {
			const result = await client.callTool({
				name: "approve_draft",
				arguments: { draftId },
			});
			expect(result.isError).toBe(true);
			const [text] = result.content as { type: string; text: string }[];
			expect(JSON.parse(text?.text ?? "null")).toEqual({
				error: { code: "read_only_key", message: "this API Key is Read only" },
			});
		} finally {
			await client.close();
		}
		expect(await draftRow(draftId)).toEqual(before);
	});

	test("api.mcp: a Full key lists the write tools with their hints, and a bad input is a validation_error result", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const client = await mcpClient(key);
		try {
			const { tools } = await client.listTools();
			const byName = new Map(tools.map((t) => [t.name, t]));
			expect(byName.get("approve_draft")?.annotations?.openWorldHint).toBe(
				true,
			);
			expect(byName.get("delete_account")?.annotations?.destructiveHint).toBe(
				true,
			);
			expect(byName.has("admin_usage")).toBe(false);
			const result = await client.callTool({
				name: "get_thread",
				arguments: { id: "not-a-uuid" },
			});
			expect(result.isError).toBe(true);
			const [text] = result.content as { type: string; text: string }[];
			expect(JSON.parse(text?.text ?? "null").error.code).toBe(
				"validation_error",
			);
		} finally {
			await client.close();
		}
	});

	test("api.rate-limit: a JSON-RPC batch on /api/mcp is refused before any tool runs, so one request is one call", async () => {
		const key = await makeKey(alice.user.uid, { kind: "full" });
		const toolCall = (id: number) => ({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name: "list_threads", arguments: { view: "waiting" } },
		});
		const res = await fetch(`${server.origin}/api/mcp`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${key}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify([toolCall(1), toolCall(2)]),
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: { code: number } };
		expect(body.error.code).toBe(-32600);
	});

	test("api.mcp: GET and DELETE /api/mcp answer 405; no credential is 401", async () => {
		const key = await makeKey(alice.user.uid, { kind: "read" });
		for (const method of ["GET", "DELETE"]) {
			const res = await call(method, "/api/mcp", key);
			expect(res.status).toBe(405);
			expect(res.headers.get("allow")).toBe("POST");
		}
		const res = await fetch(`${server.origin}/api/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(await errorOf(res)).toEqual({ status: 401, code: "unauthorized" });
	});
});

describe.skipIf(!ready)("api.no-key-in-logs", () => {
	test("api.no-key-in-logs: no key made in this file appears in any server log line", async () => {
		expect(madeKeys.length).toBeGreaterThan(20);
		const logs = server.logs.join("\n");
		expect(logs.length).toBeGreaterThan(0);
		for (const key of madeKeys) {
			expect(logs).not.toContain(key);
			expect(logs).not.toContain(key.slice(9));
		}
	});
});
