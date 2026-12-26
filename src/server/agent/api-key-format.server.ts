/**
 * The API Key format (spec 003 data-model.md): `jobs_` plus 32 random bytes
 * in base64url, 48 characters in all. A key of 256 random bits needs no
 * slow hash, so the stored form is its sha256 hex and lookup is by hash.
 * The key itself is never stored or logged (`apikey.stored-hashed`,
 * `api.no-key-in-logs`).
 */
import { createHash } from "node:crypto";

import { API_KEY_PREFIX } from "#/lib/api-keys";

const KEY_BYTES = 32;
/** `jobs_` plus 43 base64url characters. */
export const API_KEY_PATTERN = /^jobs_[A-Za-z0-9_-]{43}$/;

/** A new key, from `crypto.getRandomValues`. */
export function generateApiKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
	return `${API_KEY_PREFIX}${Buffer.from(bytes).toString("base64url")}`;
}

/** sha256 hex of the whole key, as `api_keys.hash` stores it. */
export function hashApiKey(key: string): string {
	return createHash("sha256").update(key, "utf8").digest("hex");
}

/** `jobs_` plus the first 4 key characters, shown in the list (`api_keys.hint`). */
export function hintOf(key: string): string {
	return key.slice(0, API_KEY_PREFIX.length + 4);
}

/** Whether a bearer credential is a Jobs API Key rather than a JWT. */
export function looksLikeApiKey(credential: string): boolean {
	return credential.startsWith(API_KEY_PREFIX);
}
