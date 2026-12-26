/**
 * API Keys (spec 003 data-model.md, ADR-0004): the inputs of
 * `createApiKey` and `revokeApiKey`, and the list view, which never holds
 * the hash. Pure zod, client-safe: Settings, the server functions and the
 * agent operations share these schemas.
 */
import { z } from "zod";

/** Full reaches every action the web offers; Read only reaches no write. */
export const API_KEY_KINDS = ["full", "read"] as const;
export type ApiKeyKind = (typeof API_KEY_KINDS)[number];

/** At most this many unrevoked keys per User. */
export const MAX_API_KEYS = 20;
/** `90d`: expires 90 days after creation (the default); `never`: no expiry. */
export const API_KEY_EXPIRIES = ["90d", "never"] as const;
export type ApiKeyExpiry = (typeof API_KEY_EXPIRIES)[number];
export const API_KEY_EXPIRY_DAYS = 90;
/** Every key starts with this, so a leaked one is easy to spot. */
export const API_KEY_PREFIX = "jobs_";

export const createApiKeyInput = z.object({
	name: z.string().trim().min(1, "name the key").max(100),
	kind: z.enum(API_KEY_KINDS),
	expiry: z.enum(API_KEY_EXPIRIES).default("90d"),
});
export type CreateApiKeyInput = z.input<typeof createApiKeyInput>;
export type CreateApiKeyValues = z.output<typeof createApiKeyInput>;

export const revokeApiKeyInput = z.object({ id: z.uuid() });
export type RevokeApiKeyInput = z.infer<typeof revokeApiKeyInput>;

/** One key in the list (`apikey.list`). Dates are ISO 8601. */
export const ApiKeyView = z.object({
	id: z.uuid(),
	name: z.string(),
	kind: z.enum(API_KEY_KINDS),
	/** `jobs_` plus the first 4 key characters. */
	hint: z.string(),
	createdAt: z.string(),
	lastUsedAt: z.string().nullable(),
	/** Null for Never. */
	expiresAt: z.string().nullable(),
	revokedAt: z.string().nullable(),
});
export type ApiKeyView = z.infer<typeof ApiKeyView>;

/** `createApiKey`: the key itself, shown once (`apikey.shown-once`), or the 20-key cap. */
export const createApiKeyResult = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), key: z.string(), apiKey: ApiKeyView }),
	z.object({ ok: z.literal(false), reason: z.literal("too_many") }),
]);
export type CreateApiKeyResult = z.infer<typeof createApiKeyResult>;

/** `revokeApiKey`; revoking a revoked key is a no-op, another User's key is 404. */
export const revokeApiKeyResult = z.object({ ok: z.literal(true) });
export type RevokeApiKeyResult = z.infer<typeof revokeApiKeyResult>;
