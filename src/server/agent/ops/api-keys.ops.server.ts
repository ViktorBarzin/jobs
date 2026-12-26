/**
 * API Key operations (spec 003 contracts/operations.md). Owned by the API
 * Keys unit. Keys are made only in the web (`apikey.web-only-create`), so
 * there is no create operation.
 */
import { z } from "zod";

import {
	ApiKeyView,
	revokeApiKeyInput,
	revokeApiKeyResult,
} from "#/lib/api-keys";
import { listApiKeys, revokeApiKey } from "../api-keys.server";
import { type AnyOperation, defineOperation } from "../operation.server";

export const listApiKeysOperation = defineOperation({
	name: "list_api_keys",
	method: "GET",
	path: "/api-keys",
	scope: "read",
	summary:
		"The User's API Keys: name, kind, hint, created, last used, expiry and revoked.",
	webFunction: "listApiKeys",
	annotations: {},
	input: z.object({}),
	output: z.array(ApiKeyView),
	run: (ctx) => listApiKeys(ctx.db, ctx.caller.sub),
});

export const revokeApiKeyOperation = defineOperation({
	name: "revoke_api_key",
	method: "DELETE",
	path: "/api-keys/{id}",
	scope: "full",
	summary: "Revoke an API Key; its next request gets 401.",
	webFunction: "revokeApiKey",
	annotations: { destructive: true },
	input: revokeApiKeyInput,
	output: revokeApiKeyResult,
	run: (ctx, input) =>
		revokeApiKey(ctx.db, { now: ctx.clock.now() }, ctx.caller.sub, input.id),
});

export const apiKeyOperations: readonly AnyOperation[] = [
	listApiKeysOperation,
	revokeApiKeyOperation,
];
