/**
 * Research R6 and `mailbox.encrypted-credentials`: values round-trip, a
 * ciphertext moved to another row or User does not open, and rows written
 * under the previous key still read after a rotation.
 */
import { afterEach, describe, expect, test } from "bun:test";

import {
	currentKeyId,
	decryptSecret,
	encryptSecret,
	keyIdOf,
	type SecretRef,
} from "./crypto.server";

const saved = { ...process.env };
afterEach(() => {
	for (const key of Object.keys(process.env))
		if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
});

const keyA = Buffer.alloc(32, 0xa1).toString("base64");
const keyB = Buffer.alloc(32, 0xb2).toString("base64");

function useKeys(current: string | undefined, previous?: string) {
	if (current === undefined) delete process.env.APP_ENCRYPTION_KEY;
	else process.env.APP_ENCRYPTION_KEY = current;
	if (previous === undefined) delete process.env.APP_ENCRYPTION_KEY_PREVIOUS;
	else process.env.APP_ENCRYPTION_KEY_PREVIOUS = previous;
}

const row: SecretRef = {
	table: "mailboxes",
	column: "secret",
	rowId: "7f0c2b1e-0000-4000-8000-000000000001",
	userSub: "alice",
};

describe("credential encryption", () => {
	test("round trip, and the stored bytes are not the plain value", async () => {
		useKeys(keyA);
		const bytes = await encryptSecret(row, "app-password-123");
		expect(Buffer.from(bytes).toString("utf8")).not.toContain(
			"app-password-123",
		);
		expect(bytes.length).toBe(1 + 12 + "app-password-123".length + 16);
		expect(keyIdOf(bytes)).toBe(await currentKeyId());
		expect(await decryptSecret(row, bytes)).toBe("app-password-123");
	});

	test("each write uses a fresh IV", async () => {
		useKeys(keyA);
		const one = await encryptSecret(row, "same");
		const two = await encryptSecret(row, "same");
		expect(Buffer.from(one).equals(Buffer.from(two))).toBe(false);
	});

	test("a ciphertext copied to another row or another User does not decrypt", async () => {
		useKeys(keyA);
		const bytes = await encryptSecret(row, "secret");
		await expect(
			decryptSecret({ ...row, rowId: "another-row" }, bytes),
		).rejects.toThrow("does not decrypt");
		await expect(
			decryptSecret({ ...row, userSub: "mallory" }, bytes),
		).rejects.toThrow("does not decrypt");
		await expect(
			decryptSecret({ ...row, table: "llm_keys" }, bytes),
		).rejects.toThrow("does not decrypt");
		const tampered = bytes.slice();
		tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 1;
		await expect(decryptSecret(row, tampered)).rejects.toThrow();
	});

	test("after a rotation the previous key still decrypts, and new writes use the current key", async () => {
		useKeys(keyA);
		const old = await encryptSecret(row, "written before rotation");
		const oldId = keyIdOf(old);

		useKeys(keyB, keyA);
		expect(await decryptSecret(row, old)).toBe("written before rotation");
		const fresh = await encryptSecret(row, "written after");
		expect(keyIdOf(fresh)).toBe(await currentKeyId());
		expect(keyIdOf(fresh)).not.toBe(oldId);

		useKeys(keyB);
		await expect(decryptSecret(row, old)).rejects.toThrow("no configured key");
	});

	test("without APP_ENCRYPTION_KEY nothing is encrypted", async () => {
		useKeys(undefined);
		await expect(encryptSecret(row, "x")).rejects.toThrow(
			"APP_ENCRYPTION_KEY is not set",
		);
	});
});
