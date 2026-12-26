/**
 * Credential encryption at rest (research R6): AES-256-GCM through Web
 * Crypto. A stored value is 1 byte of key id, a 12-byte random IV, then the
 * ciphertext with its 16-byte tag. The additional authenticated data is
 * `<table>:<column>:<row id>:<user sub>`, so a ciphertext copied to another
 * row or User fails to decrypt.
 *
 * Encrypt always uses APP_ENCRYPTION_KEY; decrypt picks the key by id, so
 * rows written under APP_ENCRYPTION_KEY_PREVIOUS still read until the Admin
 * re-encrypts them (`adminRekeyCredentials`).
 */
import { type EncryptionKeys, encryptionKeys } from "./env.server";

/** Where a secret lives; bound into the ciphertext as AAD. */
export interface SecretRef {
	table: "mailboxes" | "llm_keys";
	column: "secret";
	/** The row's primary key: `mailboxes.id`, or `llm_keys.user_sub`. */
	rowId: string;
	userSub: string;
}

const IV_BYTES = 12;
const HEADER_BYTES = 1 + IV_BYTES;

export class SecretError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SecretError";
	}
}

interface LoadedKey {
	id: number;
	key: CryptoKey;
}

const imported = new Map<string, Promise<CryptoKey>>();

/** The key id: the first byte of the key's SHA-256, so it needs no config of its own. */
async function idOf(raw: Uint8Array): Promise<number> {
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", toBuffer(raw)),
	);
	return digest[0] ?? 0;
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

async function load(raw: Uint8Array): Promise<LoadedKey> {
	const cacheKey = Buffer.from(raw).toString("base64");
	let key = imported.get(cacheKey);
	if (!key) {
		key = crypto.subtle.importKey(
			"raw",
			toBuffer(raw),
			{ name: "AES-GCM" },
			false,
			["encrypt", "decrypt"],
		);
		imported.set(cacheKey, key);
	}
	return { id: await idOf(raw), key: await key };
}

function keys(): EncryptionKeys {
	const configured = encryptionKeys();
	if (configured === null)
		throw new SecretError("APP_ENCRYPTION_KEY is not set");
	return configured;
}

function aad(ref: SecretRef): ArrayBuffer {
	return toBuffer(
		new TextEncoder().encode(
			`${ref.table}:${ref.column}:${ref.rowId}:${ref.userSub}`,
		),
	);
}

/** The id of the key that encrypts new values. */
export async function currentKeyId(): Promise<number> {
	return idOf(keys().current);
}

/** The key id a stored value was written with. */
export function keyIdOf(bytes: Uint8Array): number {
	if (bytes.length < HEADER_BYTES + 16)
		throw new SecretError("not an encrypted value");
	return bytes[0] ?? 0;
}

export async function encryptSecret(
	ref: SecretRef,
	plaintext: string,
): Promise<Uint8Array> {
	const { id, key } = await load(keys().current);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const sealed = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: aad(ref) },
			key,
			toBuffer(new TextEncoder().encode(plaintext)),
		),
	);
	const out = new Uint8Array(HEADER_BYTES + sealed.length);
	out[0] = id;
	out.set(iv, 1);
	out.set(sealed, HEADER_BYTES);
	return out;
}

/**
 * The plaintext, or a SecretError when no configured key opens it: the
 * wrong key, a changed byte, or a value copied from another row or User.
 */
export async function decryptSecret(
	ref: SecretRef,
	bytes: Uint8Array,
): Promise<string> {
	const id = keyIdOf(bytes);
	const { current, previous } = keys();
	const candidates: LoadedKey[] = [];
	for (const raw of previous ? [current, previous] : [current]) {
		const loaded = await load(raw);
		if (loaded.id === id) candidates.push(loaded);
	}
	if (candidates.length === 0)
		throw new SecretError(`no configured key has id ${id}`);
	const iv = bytes.slice(1, HEADER_BYTES);
	const sealed = bytes.slice(HEADER_BYTES);
	for (const { key } of candidates) {
		try {
			const plain = await crypto.subtle.decrypt(
				{ name: "AES-GCM", iv, additionalData: aad(ref) },
				key,
				toBuffer(sealed),
			);
			return new TextDecoder().decode(plain);
		} catch {
			// The other key with the same id, if any.
		}
	}
	throw new SecretError("the secret does not decrypt for this row");
}
