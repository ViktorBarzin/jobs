/**
 * Credential key rotation (research R6, `mailbox.encrypted-credentials`):
 * every `mailboxes.secret` and `llm_keys.secret` written under
 * APP_ENCRYPTION_KEY_PREVIOUS is decrypted and written again under
 * APP_ENCRYPTION_KEY. Once `remainingOnOldKey` is 0 the previous key can
 * leave Vault.
 *
 * Each row is rewritten only if it still holds the bytes that were read,
 * so a User who reconnects mid-pass keeps their new secret. A row that no
 * configured key opens stays as it is and counts as remaining.
 */
import { and, eq, isNotNull } from "drizzle-orm";

import {
	currentKeyId,
	decryptSecret,
	encryptSecret,
	keyIdOf,
	type SecretRef,
} from "../crypto.server";
import { llmKeys, mailboxes } from "../db/schema.server";
import type { Db } from "../db.server";
import { encryptionKeys } from "../env.server";

export interface RekeyResult {
	/** Rows now written with the current key. */
	rewritten: number;
	/** Rows still on another key id: they did not decrypt, or changed mid-pass. */
	remainingOnOldKey: number;
}

interface StoredSecret {
	ref: SecretRef;
	bytes: Uint8Array;
	write(next: Uint8Array): Promise<boolean>;
}

async function keyId(raw: Uint8Array): Promise<number> {
	const copy = new Uint8Array(raw.byteLength);
	copy.set(raw);
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", copy.buffer),
	);
	return digest[0] ?? 0;
}

/**
 * Whether the previous key shares the current key's id (1 in 256): the id
 * then cannot tell them apart, so every row is rewritten.
 */
async function idsCollide(current: number): Promise<boolean> {
	const previous = encryptionKeys()?.previous;
	return previous != null && (await keyId(previous)) === current;
}

async function storedSecrets(db: Db): Promise<StoredSecret[]> {
	const boxes = await db
		.select({
			id: mailboxes.id,
			userSub: mailboxes.userSub,
			secret: mailboxes.secret,
		})
		.from(mailboxes)
		.where(isNotNull(mailboxes.secret));
	const keys = await db
		.select({ userSub: llmKeys.userSub, secret: llmKeys.secret })
		.from(llmKeys);
	const out: StoredSecret[] = [];
	for (const box of boxes) {
		const bytes = box.secret;
		if (!bytes) continue;
		out.push({
			ref: {
				table: "mailboxes",
				column: "secret",
				rowId: box.id,
				userSub: box.userSub,
			},
			bytes,
			write: async (next) =>
				(
					await db
						.update(mailboxes)
						.set({ secret: next })
						.where(and(eq(mailboxes.id, box.id), eq(mailboxes.secret, bytes)))
						.returning({ id: mailboxes.id })
				).length === 1,
		});
	}
	for (const key of keys)
		out.push({
			ref: {
				table: "llm_keys",
				column: "secret",
				rowId: key.userSub,
				userSub: key.userSub,
			},
			bytes: key.secret,
			write: async (next) =>
				(
					await db
						.update(llmKeys)
						.set({ secret: next })
						.where(
							and(
								eq(llmKeys.userSub, key.userSub),
								eq(llmKeys.secret, key.secret),
							),
						)
						.returning({ sub: llmKeys.userSub })
				).length === 1,
		});
	return out;
}

/** One pass over every stored secret; safe to run again. */
export async function rekeyCredentials(db: Db): Promise<RekeyResult> {
	const current = await currentKeyId();
	const collide = await idsCollide(current);
	let rewritten = 0;
	let failed = 0;
	for (const stored of await storedSecrets(db)) {
		if (!collide && keyIdOf(stored.bytes) === current) continue;
		let plain: string;
		try {
			plain = await decryptSecret(stored.ref, stored.bytes);
		} catch {
			failed += 1;
			continue;
		}
		if (await stored.write(await encryptSecret(stored.ref, plain)))
			rewritten += 1;
	}
	if (collide) return { rewritten, remainingOnOldKey: failed };
	let remainingOnOldKey = 0;
	for (const stored of await storedSecrets(db))
		if (keyIdOf(stored.bytes) !== current) remainingOnOldKey += 1;
	return { rewritten, remainingOnOldKey };
}
