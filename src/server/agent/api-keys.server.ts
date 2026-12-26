/**
 * API Keys (spec 003, `apikey.*`; plan "Keys"; ADR-0004). A key is made
 * only in the web (`apikey.web-only-create`) and shown once; the row holds
 * its sha256 and hint, never the key (`apikey.stored-hashed`). Making one
 * queues `apikey.notice` in the same transaction, so the mail goes only if
 * the key exists. Create and revoke publish `apiKeyKeys.all` at COMMIT.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";

import {
	API_KEY_EXPIRY_DAYS,
	type ApiKeyView,
	type CreateApiKeyResult,
	type CreateApiKeyValues,
	MAX_API_KEYS,
	type RevokeApiKeyResult,
} from "#/lib/api-keys";
import { apiKeyKeys } from "#/lib/query-keys";
import { apiKeys } from "../db/schema.server";
import type { Db } from "../db.server";
import type { JobSender } from "../jobs/send.server";
import { publishToUser } from "../publish.server";
import { generateApiKey, hashApiKey, hintOf } from "./api-key-format.server";

const DAY_MS = 86_400_000;

export interface ApiKeyWriteDeps {
	now: Date;
	/** The writing tab's x-client-id, so it skips its own event; null from the API. */
	source?: string | null;
}

export interface CreateApiKeyDeps extends ApiKeyWriteDeps {
	jobs: JobSender;
}

/** Every column but `hash`: the list never reads it. */
const viewColumns = {
	id: apiKeys.id,
	name: apiKeys.name,
	kind: apiKeys.kind,
	hint: apiKeys.hint,
	createdAt: apiKeys.createdAt,
	lastUsedAt: apiKeys.lastUsedAt,
	expiresAt: apiKeys.expiresAt,
	revokedAt: apiKeys.revokedAt,
};

interface ViewRow {
	id: string;
	name: string;
	kind: ApiKeyView["kind"];
	hint: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
}

function toView(row: ViewRow): ApiKeyView {
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		hint: row.hint,
		createdAt: row.createdAt.toISOString(),
		lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
		expiresAt: row.expiresAt?.toISOString() ?? null,
		revokedAt: row.revokedAt?.toISOString() ?? null,
	};
}

/**
 * Makes a key (`apikey.create`): refused past 20 unrevoked keys; otherwise
 * the row, the `apikey.notice` job and the realtime event commit together,
 * and the key is returned this once (`apikey.shown-once`).
 */
export async function createApiKey(
	db: Db,
	deps: CreateApiKeyDeps,
	sub: string,
	input: CreateApiKeyValues,
): Promise<CreateApiKeyResult> {
	return db.transaction(async (tx) => {
		// Two tabs making keys at once must not both pass the cap.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtextextended(${`api_keys:${sub}`}, 0))`,
		);
		const [held] = await tx
			.select({ n: count() })
			.from(apiKeys)
			.where(and(eq(apiKeys.userSub, sub), isNull(apiKeys.revokedAt)));
		if ((held?.n ?? 0) >= MAX_API_KEYS)
			return { ok: false, reason: "too_many" } as const;

		const key = generateApiKey();
		const createdAt = deps.now;
		const expiresAt =
			input.expiry === "never"
				? null
				: new Date(createdAt.getTime() + API_KEY_EXPIRY_DAYS * DAY_MS);
		const [row] = await tx
			.insert(apiKeys)
			.values({
				userSub: sub,
				name: input.name,
				kind: input.kind,
				hash: hashApiKey(key),
				hint: hintOf(key),
				createdAt,
				expiresAt,
			})
			.returning(viewColumns);
		if (!row) throw new Error("the API Key insert returned no row");
		await deps.jobs.send("apikey.notice", { apiKeyId: row.id }, { tx });
		await publishToUser(tx, sub, [apiKeyKeys.all], deps.source ?? null);
		return { ok: true, key, apiKey: toView(row) } as const;
	});
}

/** The User's keys, newest first, revoked ones included (`apikey.list`). */
export async function listApiKeys(db: Db, sub: string): Promise<ApiKeyView[]> {
	const rows = await db
		.select(viewColumns)
		.from(apiKeys)
		.where(eq(apiKeys.userSub, sub))
		.orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
	return rows.map(toView);
}

/**
 * Revokes a key of the User's (`apikey.revoke`); the caller check reads
 * `revoked_at`, so its next request gets 401. A revoked key stays revoked;
 * another User's id, or none, is 404 (`api.own-data-only`).
 */
export async function revokeApiKey(
	db: Db,
	deps: ApiKeyWriteDeps,
	sub: string,
	id: string,
): Promise<RevokeApiKeyResult> {
	await db.transaction(async (tx) => {
		const own = and(eq(apiKeys.id, id), eq(apiKeys.userSub, sub));
		const revoked = await tx
			.update(apiKeys)
			.set({ revokedAt: deps.now })
			.where(and(own, isNull(apiKeys.revokedAt)))
			.returning({ id: apiKeys.id });
		if (revoked.length > 0) {
			await publishToUser(tx, sub, [apiKeyKeys.all], deps.source ?? null);
			return;
		}
		const [exists] = await tx
			.select({ id: apiKeys.id })
			.from(apiKeys)
			.where(own);
		if (!exists) throw new ApiError(404, "not_found", "no such API Key");
	});
	return { ok: true };
}
