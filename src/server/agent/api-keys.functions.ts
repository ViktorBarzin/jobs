/**
 * API Key server functions for Settings (spec 003 contracts/operations.md):
 * `createApiKey` is web only (`apikey.web-only-create`); `listApiKeys` and
 * `revokeApiKey` are also the `list_api_keys` and `revoke_api_key`
 * operations. None but `createApiKey`'s answer holds a key.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import {
	type ApiKeyView,
	type CreateApiKeyResult,
	createApiKeyInput,
	type RevokeApiKeyResult,
	revokeApiKeyInput,
} from "#/lib/api-keys";
import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { webJobs } from "../jobs/send.server";
import { requireUserSub } from "../me.server";
import {
	createApiKey as create,
	listApiKeys as list,
	revokeApiKey as revoke,
} from "./api-keys.server";

export const listApiKeys = createServerFn({ method: "GET" }).handler(
	async (): Promise<ApiKeyView[]> => {
		const { sub } = await requireUserSub(getRequest());
		return list(pool.getDb(), sub);
	},
);

/** The key comes back in this answer only (`apikey.shown-once`). */
export const createApiKey = createServerFn({ method: "POST" })
	.validator(createApiKeyInput)
	.handler(async ({ data }): Promise<CreateApiKeyResult> => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		const db = pool.getDb();
		return create(
			db,
			{
				jobs: webJobs,
				now: externals(db).clock.now(),
				source: request.headers.get("x-client-id"),
			},
			sub,
			data,
		);
	});

export const revokeApiKey = createServerFn({ method: "POST" })
	.validator(revokeApiKeyInput)
	.handler(async ({ data }): Promise<RevokeApiKeyResult> => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		const db = pool.getDb();
		return revoke(
			db,
			{
				now: externals(db).clock.now(),
				source: request.headers.get("x-client-id"),
			},
			sub,
			data.id,
		);
	});
