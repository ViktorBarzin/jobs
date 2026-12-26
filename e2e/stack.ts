/**
 * The e2e stack, run by Playwright's webServer with Bun: a migrated throwaway
 * database (TEST_DATABASE_URL), the mock Authentik in open sign-up mode, the
 * built server on E2E_PORT and the built worker, both with
 * NODE_ENV=test FAKE_EXTERNALS=fixtures and a fresh FAKE_STATE_DIR, so every
 * outside service is a fixture fake and no request leaves the machine. A
 * control API on E2E_CONTROL_PORT lets the specs (which run under Node)
 * drive the mock, the database, the job queue and the fakes.
 *
 * Control endpoints (POST, JSON):
 * - /user {username, groups}, /login-as {username}, /grant {username}
 * - /onboard {username, llm: "own"|"none", apiKey?, level?, privacy?}
 * - /sql {query, params?}: test seeding, returns rows
 * - /seed-thread {username, notify, company?, role?}: a thread with a waiting Draft
 * - /job {name, data, timeoutMs?, raw?}: sends a pg-boss job and waits for it
 *   to settle; `raw` skips the payload check so the worker sees a bad payload
 * - /fake/drop-eml {username, name, daysAgo?, headers?, gmail?}
 * - /fake/smtp-outbox, /fake/smtp-refuse-next, /fake/google-calls,
 *   /fake/google-account {account}, /fake/llm-calls, /fake/llm-script {errors},
 *   /fake/http-calls, /fake/http-override {key, fixture}, /fake/noreply-outbox,
 *   /fake/clock {now}
 * - /kill-listen, /listen-pid
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startMockAuthentik } from "@viktorbarzin/auth/testing";
import { migratedTestDatabase } from "@viktorbarzin/pg/testing";
import { PgBoss } from "pg-boss";

import { app } from "../src/app.config";
import {
	createFixtureClock,
	setFixtureClock,
} from "../src/server/fakes/clock.server";
import {
	dropGmailMessage,
	type FakeGoogleAccount,
	readGoogleCalls,
	seedGoogleAccount,
} from "../src/server/fakes/fixture-google.server";
import {
	readHttpCalls,
	setHttpOverride,
} from "../src/server/fakes/fixture-http.server";
import { dropEml } from "../src/server/fakes/fixture-imap.server";
import {
	LLM_ERRORS,
	readLlmCalls,
	type ScriptedError,
	scriptLlmErrors,
} from "../src/server/fakes/fixture-llm.server";
import { readNoreplyOutbox } from "../src/server/fakes/fixture-noreply.server";
import {
	readSmtpOutbox,
	refuseNextSend,
} from "../src/server/fakes/fixture-smtp.server";
import { seedOnboarded, seedThread } from "../src/server/fakes/seed.server";
import {
	jobOptions,
	type Payload,
	parsePayload,
	QUEUE_NAMES,
	type QueueName,
} from "../src/server/jobs/queues.server";

const APP_DIR = resolve(import.meta.dir, "..");
const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl)
	throw new Error("TEST_DATABASE_URL must point at a Postgres for e2e");
const port = Number(process.env.E2E_PORT);
const controlPort = Number(process.env.E2E_CONTROL_PORT);
const origin = `http://127.0.0.1:${port}`;
/** The credential key the server, the worker and this process share. */
const ENCRYPTION_KEY = Buffer.alloc(32, 0x5e).toString("base64");
process.env.APP_ENCRYPTION_KEY = ENCRYPTION_KEY;

const stateDir = mkdtempSync(join(tmpdir(), "jobs-e2e-fakes-"));
const clock = createFixtureClock(stateDir);

const database = await migratedTestDatabase({
	adminUrl,
	migrationsFolder: resolve(APP_DIR, "drizzle"),
	lockKey: app.migrationLockKey,
	prefix: "e2e_test",
});
const mock = await startMockAuthentik({
	clientId: app.slug,
	usersGroup: app.usersGroup,
});
mock.addUser({ username: "guest", email: null, groups: ["Public Guests"] });

// This stack runs the Authentik mode: no Cloud variables from the shell.
const inherited: Record<string, string | undefined> = { ...process.env };
for (const key of Object.keys(inherited))
	if (key.startsWith("CLOUD_")) delete inherited[key];
const common = {
	...inherited,
	NODE_ENV: "test",
	DATABASE_URL: database.url,
	PUBLIC_ORIGINS: origin,
	APP_ENCRYPTION_KEY: ENCRYPTION_KEY,
	FAKE_EXTERNALS: "fixtures",
	FAKE_STATE_DIR: stateDir,
	GMAIL_CONNECT: "on",
	GOOGLE_CLIENT_ID: "fixture-client.apps.googleusercontent.com",
	GOOGLE_CLIENT_SECRET: "fixture-client-secret",
};
const server = Bun.spawn(
	[process.execPath, resolve(APP_DIR, ".output/server/index.mjs")],
	{
		cwd: APP_DIR,
		env: {
			...common,
			HOST: "127.0.0.1",
			PORT: String(port),
			METRICS_PORT: "0",
			OIDC_DISCOVERY_URL: mock.discoveryUrl,
			OIDC_CLIENT_ID: mock.clientId,
			OIDC_CLIENT_SECRET: mock.clientSecret,
			BETTER_AUTH_SECRET: "e2e-secret-0123456789abcdef0123456789abcdef",
			AUTHENTIK_API_URL: mock.apiUrl,
			AUTHENTIK_READER_TOKEN: mock.readerToken,
			AUTHENTIK_APPROVER_TOKEN: mock.approverToken,
			SIGNUP_MODE: "open",
		},
		stdout: "inherit",
		stderr: "inherit",
	},
);
const worker = Bun.spawn(
	[process.execPath, resolve(APP_DIR, ".output/entrypoints/worker.js")],
	{
		cwd: APP_DIR,
		env: { ...common, JOB_POOL_MAX: "3" },
		stdout: "inherit",
		stderr: "inherit",
	},
);

/** The specs' own pg-boss, to send jobs and watch them settle. */
const boss = new PgBoss({
	connectionString: database.url,
	max: 2,
	schema: "pgboss",
	supervise: false,
	schedule: false,
});
boss.on("error", (err) => console.error("e2e pg-boss", err));
await boss.start();

async function listenPid(): Promise<number | null> {
	const rows = await database.client`
		select pid from pg_stat_activity
		where datname = current_database() and query ilike ${`listen%${app.realtimeChannel}%`}`;
	return (rows[0] as { pid: number } | undefined)?.pid ?? null;
}

function subOf(username: unknown): string {
	const user = mock.users.get(String(username));
	if (!user) throw new HttpError(404, `no such user ${String(username)}`);
	return user.uid;
}

class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function isQueue(name: unknown): name is QueueName {
	return QUEUE_NAMES.includes(name as QueueName);
}

async function runJob(
	name: QueueName,
	data: unknown,
	timeoutMs: number,
	raw: boolean,
) {
	let id: string | null;
	if (raw) {
		if (typeof data !== "object" || data === null)
			throw new HttpError(400, "data must be an object");
		id = await boss.send(name, data);
	} else {
		const payload: Payload<QueueName> = parsePayload(name, data);
		id = await boss.send(name, payload, jobOptions(name, payload));
	}
	if (!id)
		throw new HttpError(409, `${name} already holds a job with that key`);
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const [job] = await boss.findJobs(name, { where: { id } });
		if (job && (job.state === "completed" || job.state === "failed"))
			return { id, state: job.state, output: job.output ?? null };
		if (Date.now() > deadline)
			throw new HttpError(504, `${name} job ${id} did not settle`);
		await Bun.sleep(100);
	}
}

function scripted(errors: unknown): ScriptedError[] {
	if (!Array.isArray(errors))
		throw new HttpError(400, "errors must be an array");
	return errors.map((e) => {
		if (typeof e === "string" && e in LLM_ERRORS)
			return LLM_ERRORS[e as keyof typeof LLM_ERRORS];
		return e as ScriptedError;
	});
}

async function handle(
	pathname: string,
	body: Record<string, unknown>,
): Promise<unknown> {
	switch (pathname) {
		case "/user": {
			const user = mock.addUser({
				username: String(body.username),
				groups: (body.groups as string[] | undefined) ?? [],
			});
			return { uid: user.uid };
		}
		case "/login-as":
			mock.session = null;
			mock.loginAs = String(body.username);
			return { ok: true };
		case "/grant": {
			// The Admin adds the account to the users group in Authentik.
			const sub = subOf(body.username);
			const user = mock.users.get(String(body.username));
			user?.groups.push(app.usersGroup);
			await database.client`update member_checks set checked_at = now() - interval '16 minutes' where sub = ${sub}`;
			return { ok: true };
		}
		case "/onboard": {
			const sub = subOf(body.username);
			await seedOnboarded(database.client, sub, {
				llm: body.llm === "own" ? "own" : "none",
				...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
				...(body.level === null || typeof body.level === "string"
					? { level: body.level }
					: {}),
				...(body.privacy === false ? { privacy: false } : {}),
			});
			return { sub };
		}
		case "/sql":
			return database.client.unsafe(
				String(body.query),
				(body.params as unknown[] | undefined) ?? [],
			);
		case "/seed-thread":
			return seedThread(database.client, subOf(body.username), {
				notify: body.notify === true,
				...(typeof body.company === "string" ? { company: body.company } : {}),
				...(typeof body.role === "string" ? { role: body.role } : {}),
			});
		case "/job": {
			if (!isQueue(body.name))
				throw new HttpError(400, `no queue ${String(body.name)}`);
			return runJob(
				body.name,
				body.data ?? {},
				Number(body.timeoutMs ?? 20_000),
				body.raw === true,
			);
		}
		case "/fake/drop-eml": {
			const options = {
				now: clock.now(),
				...(typeof body.daysAgo === "number" ? { daysAgo: body.daysAgo } : {}),
				...(body.headers
					? { headers: body.headers as Record<string, string> }
					: {}),
			};
			if (body.gmail === true)
				return dropGmailMessage(
					stateDir,
					String(body.username),
					String(body.name),
					options,
				);
			return {
				uid: dropEml(
					stateDir,
					String(body.username),
					String(body.name),
					options,
				),
			};
		}
		case "/fake/smtp-outbox":
			return readSmtpOutbox(stateDir);
		case "/fake/smtp-refuse-next":
			refuseNextSend(stateDir);
			return { ok: true };
		case "/fake/google-calls":
			return readGoogleCalls(stateDir);
		case "/fake/google-account":
			seedGoogleAccount(stateDir, body.account as FakeGoogleAccount);
			return { ok: true };
		case "/fake/llm-calls":
			return readLlmCalls(stateDir);
		case "/fake/llm-script":
			scriptLlmErrors(stateDir, scripted(body.errors));
			return { ok: true };
		case "/fake/http-calls":
			return readHttpCalls(stateDir);
		case "/fake/http-override":
			setHttpOverride(
				stateDir,
				String(body.key),
				(body.fixture as { status?: number; body?: string } | null) ?? null,
			);
			return { ok: true };
		case "/fake/noreply-outbox":
			return readNoreplyOutbox(stateDir);
		case "/fake/clock":
			setFixtureClock(
				stateDir,
				typeof body.now === "string" ? new Date(body.now) : null,
			);
			return { now: clock.now().toISOString() };
		case "/kill-listen": {
			const pid = await listenPid();
			if (pid === null) throw new HttpError(409, "no LISTEN");
			await database.client`select pg_terminate_backend(${pid})`;
			return { pid };
		}
		case "/listen-pid":
			return { pid: await listenPid() };
		default:
			throw new HttpError(404, "not found");
	}
}

const control = Bun.serve({
	hostname: "127.0.0.1",
	port: controlPort,
	async fetch(request) {
		const { pathname } = new URL(request.url);
		const body =
			request.method === "POST"
				? ((await request.json()) as Record<string, unknown>)
				: {};
		try {
			return Response.json(await handle(pathname, body));
		} catch (err) {
			const status = err instanceof HttpError ? err.status : 500;
			return new Response(err instanceof Error ? err.message : String(err), {
				status,
			});
		}
	},
});

let stopping = false;
async function stop() {
	if (stopping) return;
	stopping = true;
	server.kill("SIGTERM");
	worker.kill("SIGTERM");
	await Promise.race([
		Promise.all([server.exited, worker.exited]),
		Bun.sleep(3_000),
	]);
	server.kill(9);
	worker.kill(9);
	await control.stop(true);
	await boss.stop({ graceful: false });
	await mock.stop();
	await database.drop();
	rmSync(stateDir, { recursive: true, force: true });
	process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
for (const [name, child] of [
	["server", server],
	["worker", worker],
] as const)
	void child.exited.then((code) => {
		if (!stopping) {
			console.error(`${name} exited with ${code}`);
			void stop();
		}
	});
