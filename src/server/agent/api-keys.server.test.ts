/**
 * API Keys (spec 003 plan step 1) on a real Postgres: the row holds only
 * the hash and hint, the key comes back once, the 21st unrevoked key is
 * refused, 90 days or Never, the notice job is queued in the same
 * transaction, revoke stops the key at once, and another User's id is 404.
 * The `list_api_keys` and `revoke_api_key` operations answer as the web.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";
import { eq, sql } from "drizzle-orm";

import { createApiKeyInput } from "#/lib/api-keys";
import { apiKeys, memberChecks } from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import { hashApiKey } from "./api-key-format.server";
import { createApiKey, listApiKeys, revokeApiKey } from "./api-keys.server";
import { type Caller, type CallerAuth, resolveCaller } from "./caller.server";
import type { OperationContext } from "./operation.server";
import {
	listApiKeysOperation,
	revokeApiKeyOperation,
} from "./ops/api-keys.ops.server";

let database: TestDb;
const NOW = new Date("2026-12-26T12:00:00.000Z");
const DAY_MS = 86_400_000;

interface SentJob {
	name: string;
	data: unknown;
	inTx: boolean;
}
const sent: SentJob[] = [];
const jobs: JobSender = {
	async send(name, data, options) {
		if (options?.tx) await options.tx.execute(sql`select 1`);
		sent.push({ name, data, inTx: Boolean(options?.tx) });
		return crypto.randomUUID();
	},
};

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("api_keys_test");
});
afterAll(async () => {
	await database?.drop();
});

function make(sub: string, input: Record<string, unknown>) {
	return createApiKey(
		database.db,
		{ jobs, now: NOW },
		sub,
		createApiKeyInput.parse(input),
	);
}

async function made(sub: string, input: Record<string, unknown>) {
	const result = await make(sub, input);
	if (!result.ok) throw new Error("expected a key");
	return result;
}

/** Every column of every key row of the User, as one text per row. */
async function rawRows(sub: string): Promise<string[]> {
	const rows = await database.db.execute<{ row: string }>(
		sql`select row_to_json(k)::text as row from api_keys k where user_sub = ${sub}`,
	);
	return [...rows].map((r) => r.row);
}

describe.skipIf(!testAdminUrl)("API Keys", () => {
	test("apikey.stored-hashed: the row holds the sha256 and the hint, never the key (outcome.no-plaintext-keys)", async () => {
		const { key, apiKey } = await made("hashed", {
			name: "laptop",
			kind: "full",
		});
		expect(key).toMatch(/^jobs_[A-Za-z0-9_-]{43}$/);
		const [row] = await database.db
			.select()
			.from(apiKeys)
			.where(eq(apiKeys.id, apiKey.id));
		expect(row?.hash).toBe(hashApiKey(key));
		expect(row?.hint).toBe(key.slice(0, 9));
		const raw = await rawRows("hashed");
		expect(raw).toHaveLength(1);
		expect(raw[0]).not.toContain(key);
		expect(raw[0]).not.toContain(key.slice(9));
	});

	test("apikey.shown-once: the key comes back from create only; the list has no key and no hash", async () => {
		const { key } = await made("once", { name: "agent", kind: "read" });
		const list = await listApiKeys(database.db, "once");
		expect(list).toHaveLength(1);
		expect(JSON.stringify(list)).not.toContain(key);
		expect(JSON.stringify(list)).not.toContain(hashApiKey(key));
		expect(Object.keys(list[0] ?? {}).sort()).toEqual([
			"createdAt",
			"expiresAt",
			"hint",
			"id",
			"kind",
			"lastUsedAt",
			"name",
			"revokedAt",
		]);
	});

	test("apikey.list: name, kind, created, last used and expiry, newest first", async () => {
		const first = await made("listed", { name: "first", kind: "read" });
		await database.db
			.update(apiKeys)
			.set({ createdAt: new Date(NOW.getTime() - 1000) })
			.where(eq(apiKeys.id, first.apiKey.id));
		await made("listed", { name: "second", kind: "full", expiry: "never" });
		const list = await listApiKeys(database.db, "listed");
		expect(list.map((k) => [k.name, k.kind, k.lastUsedAt])).toEqual([
			["second", "full", null],
			["first", "read", null],
		]);
		expect(list[0]?.createdAt).toBe(NOW.toISOString());
	});

	test("apikey.create: 90 days by default, null for Never", async () => {
		const ninety = await made("expiry", { name: "default", kind: "read" });
		expect(ninety.apiKey.expiresAt).toBe(
			new Date(NOW.getTime() + 90 * DAY_MS).toISOString(),
		);
		const never = await made("expiry", {
			name: "forever",
			kind: "read",
			expiry: "never",
		});
		expect(never.apiKey.expiresAt).toBeNull();
	});

	test("apikey.create: the 21st unrevoked key is refused; revoking one makes room", async () => {
		const ids: string[] = [];
		for (let i = 1; i <= 20; i++)
			ids.push(
				(await made("capped", { name: `k${i}`, kind: "read" })).apiKey.id,
			);
		expect(await make("capped", { name: "k21", kind: "read" })).toEqual({
			ok: false,
			reason: "too_many",
		});
		expect(await listApiKeys(database.db, "capped")).toHaveLength(20);
		await revokeApiKey(database.db, { now: NOW }, "capped", ids[0] ?? "");
		expect((await make("capped", { name: "k21", kind: "read" })).ok).toBe(true);
	});

	test("apikey.creation-mail: apikey.notice is queued inside the key's transaction", async () => {
		sent.length = 0;
		const { apiKey } = await made("noticed", { name: "ci", kind: "full" });
		expect(sent).toEqual([
			{ name: "apikey.notice", data: { apiKeyId: apiKey.id }, inTx: true },
		]);
	});

	test("apikey.revoke: revoked at once, a second revoke is a no-op, another User's id is 404", async () => {
		const { apiKey } = await made("revoker", { name: "old", kind: "full" });
		expect(
			await revokeApiKey(database.db, { now: NOW }, "revoker", apiKey.id),
		).toEqual({ ok: true });
		const later = new Date(NOW.getTime() + 60_000);
		await revokeApiKey(database.db, { now: later }, "revoker", apiKey.id);
		const [view] = await listApiKeys(database.db, "revoker");
		expect(view?.revokedAt).toBe(NOW.toISOString());

		const theirs = await made("victim", { name: "theirs", kind: "full" });
		const error = await revokeApiKey(
			database.db,
			{ now: NOW },
			"revoker",
			theirs.apiKey.id,
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(404);
		const [untouched] = await listApiKeys(database.db, "victim");
		expect(untouched?.revokedAt).toBeNull();
	});

	test("outcome.revoke-immediate: a revoked key's next request is 401 invalid_api_key", async () => {
		await database.db.insert(memberChecks).values({
			sub: "immediate",
			username: "immediate",
			member: true,
			admin: false,
			source: "id_token",
			checkedAt: NOW,
		});
		const { key, apiKey } = await made("immediate", {
			name: "agent",
			kind: "read",
		});
		const noJwt: CallerAuth = {
			requireUser: async () => {
				throw new Error("the key path never asks appAuth");
			},
			requireAdmin: async () => {},
			currentMembershipOrNull: async () => ({ member: true, admin: false }),
		};
		const request = () =>
			new Request("http://jobs.test/api/v1/me", {
				headers: { authorization: `Bearer ${key}` },
			});
		const before = await resolveCaller(request(), {
			db: database.db,
			auth: noJwt,
			now: NOW,
		});
		expect(before.sub).toBe("immediate");
		await revokeApiKey(database.db, { now: NOW }, "immediate", apiKey.id);
		const error = await resolveCaller(request(), {
			db: database.db,
			auth: noJwt,
			now: NOW,
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(401);
		expect((error as ApiError).code).toBe("invalid_api_key");
	});
});

describe.skipIf(!testAdminUrl)("API Key operations", () => {
	function ctx(sub: string, scope: Caller["scope"]): OperationContext {
		return {
			db: database.db,
			caller: {
				user: { sub, username: sub, via: "token", member: true, admin: false },
				sub,
				scope,
				keyId: null,
			},
			jobs,
			clock: { now: () => NOW },
			origin: "http://jobs.test",
		};
	}

	test("api.one-operation-set: list_api_keys answers as listApiKeys", async () => {
		await made("op-list", { name: "one", kind: "read" });
		const answer = await listApiKeysOperation.run(ctx("op-list", "read"), {});
		expect(answer).toEqual(await listApiKeys(database.db, "op-list"));
		expect(listApiKeysOperation.output.parse(answer)).toHaveLength(1);
	});

	test("apikey.revoke: revoke_api_key revokes the caller's key; another User's is 404", async () => {
		const mine = await made("op-revoke", { name: "mine", kind: "full" });
		const theirs = await made("op-other", { name: "theirs", kind: "full" });
		expect(
			await revokeApiKeyOperation.run(ctx("op-revoke", "full"), {
				id: mine.apiKey.id,
			}),
		).toEqual({ ok: true });
		const [view] = await listApiKeys(database.db, "op-revoke");
		expect(view?.revokedAt).toBe(NOW.toISOString());
		const error = await revokeApiKeyOperation
			.run(ctx("op-revoke", "full"), { id: theirs.apiKey.id })
			.catch((e: unknown) => e);
		expect((error as ApiError).status).toBe(404);
	});
});
