/**
 * The agent API caller (spec 003 plan step 2, ADR-0004) at function level,
 * on a real Postgres with the mock Authentik from @viktorbarzin/auth/testing
 * signing real JWTs: a valid key resolves to its User, the same User a JWT
 * resolves to; a revoked, expired or unknown key, or one whose User is
 * gone, is 401 `invalid_api_key`; a key whose owner must sign in on the
 * web again is 401 `unauthorized`; a Read only key cannot write; the 121st
 * request in a minute is 429 with Retry-After; no answer echoes the key.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type AppAuth, createAppAuth } from "@viktorbarzin/auth";
import {
	CookieJar,
	type MockAuthentik,
	type MockUser,
	startMockAuthentik,
} from "@viktorbarzin/auth/testing";
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { app } from "#/app.config";
import { apiKeys, memberChecks } from "../db/schema.server";
import { authConfig } from "../env.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { generateApiKey, hashApiKey, hintOf } from "./api-key-format.server";
import {
	agentApi,
	type CallerDeps,
	requireOperationAccess,
	resolveCaller,
} from "./caller.server";

const ENV = [
	"OIDC_DISCOVERY_URL",
	"OIDC_CLIENT_ID",
	"OIDC_CLIENT_SECRET",
	"BETTER_AUTH_SECRET",
	"AUTHENTIK_API_URL",
	"AUTHENTIK_APPROVER_TOKEN",
	"SIGNUP_MODE",
	"PUBLIC_ORIGINS",
] as const;

let database: TestDb;
let mock: MockAuthentik;
let auth: AppAuth<Record<never, never>>;
let agent: MockUser;
let jwt: string;

const NOW = new Date("2027-01-12T10:00:30.000Z");
const ORIGIN = "http://127.0.0.1:3999";

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("agent_caller");
	mock = await startMockAuthentik({
		clientId: app.slug,
		usersGroup: app.usersGroup,
	});
	const env: Record<(typeof ENV)[number], string> = {
		OIDC_DISCOVERY_URL: mock.discoveryUrl,
		OIDC_CLIENT_ID: mock.clientId,
		OIDC_CLIENT_SECRET: mock.clientSecret,
		BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
		AUTHENTIK_API_URL: mock.apiUrl,
		AUTHENTIK_APPROVER_TOKEN: mock.approverToken,
		SIGNUP_MODE: "open",
		PUBLIC_ORIGINS: ORIGIN,
	};
	Object.assign(process.env, env);
	auth = createAppAuth(() => authConfig(() => database.db));
	agent = mock.addUser({
		username: "agent@example.com",
		groups: [app.usersGroup],
	});
	jwt = await mock.mintAccessToken({
		sub: agent.uid,
		preferred_username: agent.username,
		groups: agent.groups,
	});
	await signInOnWeb(agent.username);
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await mock?.stop();
	await database?.drop();
	for (const name of ENV) delete process.env[name];
});

/**
 * A web sign-in, as a key's owner has made one: it records the member_checks
 * row a key needs and the refresh token its 15-minute re-check uses. The
 * app's routes run in-process: /api/auth/start and /api/auth/finish as the
 * app's route files call them, the rest through Better Auth's handler.
 */
async function signInOnWeb(username: string): Promise<void> {
	mock.session = null;
	mock.loginAs = username;
	const jar = new CookieJar();
	let url = `${ORIGIN}/api/auth/start?return=%2F`;
	for (let hop = 0; hop < 12; hop++) {
		const target = new URL(url);
		let response: Response;
		if (target.origin === ORIGIN) {
			const req = new Request(url, { headers: { cookie: jar.header() } });
			response =
				target.pathname === "/api/auth/start"
					? await auth.startSignIn(req)
					: target.pathname === "/api/auth/finish"
						? await auth.finishSignIn(req)
						: await auth.handleAuthRequest(req);
			jar.store(response);
		} else {
			response = await fetch(url, { redirect: "manual" });
		}
		const location = response.headers.get("location");
		if (response.status < 300 || response.status >= 400 || !location) {
			const [row] = await database.db
				.select()
				.from(memberChecks)
				.where(eq(memberChecks.sub, mock.users.get(username)?.uid ?? ""));
			if (!row)
				throw new Error(`${username}: the web sign-in stored no answer`);
			return;
		}
		url = new URL(location, url).toString();
	}
	throw new Error(`${username}: too many redirects signing in`);
}

function request(headers: Record<string, string> = {}, path = "/api/v1/me") {
	return new Request(`${ORIGIN}${path}`, { headers });
}

function deps(now = NOW): CallerDeps {
	return { db: database.db, auth, now };
}

/** A key row for `sub`; returns the key itself. */
async function makeKey(
	sub: string,
	options: {
		kind?: "full" | "read";
		expiresAt?: Date | null;
		revokedAt?: Date | null;
	} = {},
): Promise<{ key: string; id: string }> {
	const key = generateApiKey();
	const [row] = await database.db
		.insert(apiKeys)
		.values({
			userSub: sub,
			name: "test agent",
			kind: options.kind ?? "full",
			hash: hashApiKey(key),
			hint: hintOf(key),
			expiresAt: options.expiresAt ?? null,
			revokedAt: options.revokedAt ?? null,
		})
		.returning({ id: apiKeys.id });
	if (!row) throw new Error("no key row");
	return { key, id: row.id };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
	const err = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	if (!(err instanceof ApiError))
		throw new Error(`expected an ApiError, got ${String(err)}`);
	return err;
}

describe("the key format", () => {
	test("apikey.stored-hashed: jobs_ plus 43 base64url characters; sha256 hex; a 9-character hint", () => {
		const key = generateApiKey();
		expect(key).toMatch(/^jobs_[A-Za-z0-9_-]{43}$/);
		expect(generateApiKey()).not.toBe(key);
		expect(hashApiKey(key)).toMatch(/^[0-9a-f]{64}$/);
		expect(hashApiKey(key)).not.toContain(key.slice(5));
		expect(hintOf(key)).toBe(key.slice(0, 9));
	});
});

describe.skipIf(!testAdminUrl)("api.auth: resolveCaller", () => {
	test("api.auth: a valid key resolves to its User, with the key's kind and id", async () => {
		const { key, id } = await makeKey(agent.uid, { kind: "read" });
		const caller = await resolveCaller(
			request({ authorization: `Bearer ${key}` }),
			deps(),
		);
		expect(caller).toEqual({
			user: {
				sub: agent.uid,
				username: agent.username,
				via: "token",
				member: true,
				admin: false,
			},
			sub: agent.uid,
			scope: "read",
			keyId: id,
		});
	});

	test("api.auth: a JWT and a key act as the same User", async () => {
		const { key } = await makeKey(agent.uid);
		const byKey = await resolveCaller(
			request({ authorization: `Bearer ${key}` }),
			deps(),
		);
		const byJwt = await resolveCaller(
			request({ authorization: `Bearer ${jwt}` }),
			deps(),
		);
		expect(byJwt.scope).toBe("full");
		expect(byJwt.keyId).toBeNull();
		expect(byJwt.user.via).toBe("token");
		expect({ sub: byJwt.sub, username: byJwt.user.username }).toEqual({
			sub: byKey.sub,
			username: byKey.user.username,
		});
	});

	test.each([
		["is revoked", { revokedAt: new Date("2027-01-01T00:00:00Z") }],
		["has expired", { expiresAt: new Date("2027-01-12T10:00:00Z") }],
	] as const)("apikey.revoke: a key that %s is 401 invalid_api_key", async (_what, options) => {
		const { key } = await makeKey(agent.uid, options);
		const err = await failure(
			resolveCaller(request({ authorization: `Bearer ${key}` }), deps()),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 401,
			code: "invalid_api_key",
		});
	});

	test("a key that expires later still works", async () => {
		const { key } = await makeKey(agent.uid, {
			expiresAt: new Date("2027-04-12T10:00:00Z"),
		});
		const caller = await resolveCaller(
			request({ authorization: `Bearer ${key}` }),
			deps(),
		);
		expect(caller.sub).toBe(agent.uid);
	});

	test("an unknown key is 401 invalid_api_key", async () => {
		const err = await failure(
			resolveCaller(
				request({ authorization: `Bearer ${generateApiKey()}` }),
				deps(),
			),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 401,
			code: "invalid_api_key",
		});
	});

	test("a key of a deleted User (no member_checks row) is 401 invalid_api_key", async () => {
		const { key } = await makeKey("gone-sub");
		const err = await failure(
			resolveCaller(request({ authorization: `Bearer ${key}` }), deps()),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 401,
			code: "invalid_api_key",
		});
	});

	test("api.auth: a key of a User removed from the Authentik group is 403 once the 15-minute membership answer is stale, and loses Admin the same way", async () => {
		const leaver = mock.addUser({
			username: "leaver@example.com",
			groups: [app.usersGroup, app.adminsGroup],
		});
		await signInOnWeb(leaver.username);
		const { key } = await makeKey(leaver.uid);
		const call = () =>
			resolveCaller(request({ authorization: `Bearer ${key}` }), deps());
		const stale = () =>
			database.db
				.update(memberChecks)
				.set({ checkedAt: new Date(Date.now() - 16 * 60_000) })
				.where(eq(memberChecks.sub, leaver.uid));
		expect((await call()).user.admin).toBe(true);

		leaver.groups = [app.usersGroup];
		await stale();
		const member = await call();
		expect(member.user.admin).toBe(false);
		const forbidden = await failure(
			requireOperationAccess(member, { scope: "read", admin: true }, auth),
		);
		expect(forbidden.code).toBe("forbidden");

		leaver.groups = [];
		await stale();
		const err = await failure(call());
		expect({ status: err.status, code: err.code }).toEqual({
			status: 403,
			code: "access_pending",
		});
	});

	test("a key whose owner's web sign-in is refused is 401 unauthorized, not 403 access_pending, once the answer is stale", async () => {
		const owner = mock.addUser({
			username: "signed-out@example.com",
			groups: [app.usersGroup],
		});
		await signInOnWeb(owner.username);
		const { key } = await makeKey(owner.uid);
		const call = () =>
			resolveCaller(request({ authorization: `Bearer ${key}` }), deps());
		expect((await call()).sub).toBe(owner.uid);

		// Authentik refuses the owner's refresh token, so the 15-minute
		// re-check cannot run until they sign in on the web again.
		mock.revokeRefreshTokens(owner.username);
		await database.db
			.update(memberChecks)
			.set({ checkedAt: new Date(Date.now() - 16 * 60_000) })
			.where(eq(memberChecks.sub, owner.uid));
		const err = await failure(call());
		expect({ status: err.status, code: err.code }).toEqual({
			status: 401,
			code: "unauthorized",
		});
	});

	test("a key in the query string is not read: 401 unauthorized", async () => {
		const { key } = await makeKey(agent.uid);
		const err = await failure(
			resolveCaller(request({}, `/api/v1/me?api_key=${key}`), deps()),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 401,
			code: "unauthorized",
		});
	});

	test("last_used_at is written on first use, then at most once a minute", async () => {
		const { key, id } = await makeKey(agent.uid);
		const lastUsed = async () => {
			const [row] = await database.db
				.select({ at: apiKeys.lastUsedAt })
				.from(apiKeys)
				.where(eq(apiKeys.id, id));
			return row?.at ?? null;
		};
		const call = (now: Date) =>
			resolveCaller(request({ authorization: `Bearer ${key}` }), deps(now));
		await call(NOW);
		expect(await lastUsed()).toEqual(NOW);
		await call(new Date(NOW.getTime() + 30_000));
		expect(await lastUsed()).toEqual(NOW);
		const later = new Date(NOW.getTime() + 61_000);
		await call(later);
		expect(await lastUsed()).toEqual(later);
	});
});

describe.skipIf(!testAdminUrl)("api.read-only: requireOperationAccess", () => {
	test("api.read-only: a Read only key is 403 read_only_key on a write and passes a read", async () => {
		const { key } = await makeKey(agent.uid, { kind: "read" });
		const caller = await resolveCaller(
			request({ authorization: `Bearer ${key}` }),
			deps(),
		);
		await requireOperationAccess(caller, { scope: "read" }, auth);
		const err = await failure(
			requireOperationAccess(caller, { scope: "full" }, auth),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 403,
			code: "read_only_key",
		});
	});

	test("api.full: an Admin operation needs the Admin: 403 forbidden for a member's Full key", async () => {
		const { key } = await makeKey(agent.uid, { kind: "full" });
		const caller = await resolveCaller(
			request({ authorization: `Bearer ${key}` }),
			deps(),
		);
		await requireOperationAccess(caller, { scope: "full" }, auth);
		const err = await failure(
			requireOperationAccess(caller, { scope: "read", admin: true }, auth),
		);
		expect({ status: err.status, code: err.code }).toEqual({
			status: 403,
			code: "forbidden",
		});
	});
});

describe.skipIf(!testAdminUrl)("api.rate-limit: agentApi", () => {
	test("api.rate-limit: the 121st request of a key in a minute is 429 with Retry-After; the next minute is open", async () => {
		const { key } = await makeKey(agent.uid);
		const call = (now: Date) =>
			agentApi(
				request({ authorization: `Bearer ${key}` }),
				async (caller) => Response.json({ sub: caller.sub }),
				deps(now),
			);
		for (let i = 0; i < 120; i += 1) {
			const ok = await call(NOW);
			expect(ok.status).toBe(200);
		}
		const limited = await call(NOW);
		expect(limited.status).toBe(429);
		// NOW is 30 s into its minute.
		expect(limited.headers.get("retry-after")).toBe("30");
		expect(await limited.json()).toEqual({
			error: {
				code: "rate_limited",
				message: "over 120 requests a minute; retry in 30 s",
			},
		});
		const nextMinute = await call(new Date(NOW.getTime() + 30_000));
		expect(nextMinute.status).toBe(200);
	});

	test("api.rate-limit: a JWT User has a bucket of their own, apart from their keys'", async () => {
		const response = await agentApi(
			request({ authorization: `Bearer ${jwt}` }),
			async (caller) => Response.json({ keyId: caller.keyId }),
			deps(),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ keyId: null });
	});

	test("api.no-key-in-logs: a refused key is not echoed in the answer", async () => {
		const { key } = await makeKey(agent.uid, {
			revokedAt: new Date("2027-01-01T00:00:00Z"),
		});
		const response = await agentApi(
			request({ authorization: `Bearer ${key}` }),
			async () => Response.json({ reached: true }),
			deps(),
		);
		expect(response.status).toBe(401);
		const text = await response.text();
		expect(text).not.toContain(key);
		expect(JSON.parse(text)).toEqual({
			error: {
				code: "invalid_api_key",
				message: "the API Key is unknown, expired or revoked",
			},
		});
	});

	test("a zod error from the operation is 400 validation_error with paths, never the input", async () => {
		const { key } = await makeKey(agent.uid);
		const response = await agentApi(
			request({ authorization: `Bearer ${key}` }),
			async () => {
				z.object({ name: z.string().max(3) }).parse({ name: "secret-value" });
				return Response.json({});
			},
			deps(),
		);
		expect(response.status).toBe(400);
		const text = await response.text();
		expect(text).not.toContain("secret-value");
		const body = JSON.parse(text) as {
			error: { code: string; details: { path: string[] }[] };
		};
		expect(body.error.code).toBe("validation_error");
		expect(body.error.details.map((d) => d.path)).toEqual([["name"]]);
	});
});
