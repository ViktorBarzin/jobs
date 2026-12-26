/**
 * The API Key worker (spec 003, queue `apikey.notice`): mails the User the
 * new key's name, kind and expiry through the Digest's noreply mailer, one
 * attempt, whatever the Digest setting (`apikey.creation-mail`). The row
 * holds no key, so the mail cannot carry it (`api.no-key-in-logs`).
 */
import { getLogger } from "@viktorbarzin/log";
import { eq } from "drizzle-orm";

import type { ApiKeyKind } from "#/lib/api-keys";
import { apiKeys, authAccount, authUser } from "../db/schema.server";
import type { Db } from "../db.server";
import { publicBaseUrl } from "../env.server";
import type { NoreplyMail } from "../externals/types";
import type { ApiKeyQueue, Handlers } from "../jobs/types";

const log = getLogger("jobs.agent");

const KIND_NAMES: Record<ApiKeyKind, string> = {
	full: "Full",
	read: "Read only",
};

export interface ApiKeyNotice {
	name: string;
	kind: ApiKeyKind;
	/** Null for Never. */
	expiresAt: Date | null;
}

/** The creation mail: plain text, the key's name, kind and expiry. */
export function apiKeyNoticeMail(
	to: string,
	key: ApiKeyNotice,
	baseUrl: string | null,
): NoreplyMail {
	const expires = key.expiresAt
		? key.expiresAt.toLocaleDateString("en-GB", {
				day: "numeric",
				month: "long",
				year: "numeric",
				timeZone: "UTC",
			})
		: "Never";
	const where = baseUrl ? `:\n  ${baseUrl}/settings/api-keys` : ".";
	return {
		to,
		subject: `New API Key: ${key.name}`,
		text: [
			"You made an API Key in Jobs.",
			"",
			`Name: ${key.name}`,
			`Kind: ${KIND_NAMES[key.kind]}`,
			`Expires: ${expires}`,
			"",
			`Not you? Revoke it in Settings, API Keys${where}`,
			"",
		].join("\n"),
	};
}

/** The User's sign-in address (auth_user through auth_account), as the Digest reads it. */
async function recipient(db: Db, sub: string): Promise<string | null> {
	const [row] = await db
		.select({ email: authUser.email })
		.from(authAccount)
		.innerJoin(authUser, eq(authUser.id, authAccount.userId))
		.where(eq(authAccount.accountId, sub))
		.limit(1);
	return row?.email.includes("@") ? row.email : null;
}

export function createApiKeyHandlers(): Handlers<ApiKeyQueue> {
	return {
		"apikey.notice": async ({ apiKeyId }, deps) => {
			const [key] = await deps.db
				.select({
					userSub: apiKeys.userSub,
					name: apiKeys.name,
					kind: apiKeys.kind,
					expiresAt: apiKeys.expiresAt,
				})
				.from(apiKeys)
				.where(eq(apiKeys.id, apiKeyId));
			// The account was deleted since: no one to tell.
			if (!key) return;
			const to = await recipient(deps.db, key.userSub);
			if (!to) {
				log.warn("api key notice skipped: no address", {
					user_sub: key.userSub,
				});
				return;
			}
			await deps.externals.noreply.send(
				apiKeyNoticeMail(to, key, publicBaseUrl()),
			);
		},
	};
}
