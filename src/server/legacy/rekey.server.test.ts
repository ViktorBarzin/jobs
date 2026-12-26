import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from "bun:test";
import { eq } from "drizzle-orm";

import { decryptSecret, encryptSecret, type SecretRef } from "../crypto.server";
import { llmKeys, mailboxes } from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { rekeyCredentials } from "./rekey.server";

const saved = { ...process.env };
afterEach(() => {
	for (const key of Object.keys(process.env))
		if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
});

function setKeys(current: string, previous?: string) {
	process.env.APP_ENCRYPTION_KEY = current;
	if (previous === undefined) delete process.env.APP_ENCRYPTION_KEY_PREVIOUS;
	else process.env.APP_ENCRYPTION_KEY_PREVIOUS = previous;
}

async function idOf(key: string): Promise<number> {
	const digest = new Uint8Array(
		await crypto.subtle.digest(
			"SHA-256",
			Uint8Array.from(Buffer.from(key, "base64")),
		),
	);
	return digest[0] ?? 0;
}

/** Three random keys with three different key ids. */
async function threeKeys(): Promise<[string, string, string]> {
	const keys: string[] = [];
	const ids = new Set<number>();
	while (keys.length < 3) {
		const key = Buffer.from(
			crypto.getRandomValues(new Uint8Array(32)),
		).toString("base64");
		const id = await idOf(key);
		if (ids.has(id)) continue;
		ids.add(id);
		keys.push(key);
	}
	return [keys[0] ?? "", keys[1] ?? "", keys[2] ?? ""];
}

describe.skipIf(!testAdminUrl)("adminRekeyCredentials (R6)", () => {
	let t: TestDb;
	beforeAll(async () => {
		t = await createTestDb("legacy_rekey");
	});
	afterAll(async () => {
		await t?.drop();
	});

	test("mailbox.encrypted-credentials: every secret on the previous key is rewritten with the current one; a second pass rewrites none", async () => {
		const [oldKey, newKey, lostKey] = await threeKeys();
		const [box] = await t.db
			.insert(mailboxes)
			.values({
				userSub: "u1",
				kind: "imap",
				address: "u1@example.com",
				status: "connected",
			})
			.returning({ id: mailboxes.id });
		const [lost] = await t.db
			.insert(mailboxes)
			.values({
				userSub: "u2",
				kind: "imap",
				address: "u2@example.com",
				status: "connected",
			})
			.returning({ id: mailboxes.id });
		const boxRef: SecretRef = {
			table: "mailboxes",
			column: "secret",
			rowId: box?.id ?? "",
			userSub: "u1",
		};
		const lostRef: SecretRef = {
			...boxRef,
			rowId: lost?.id ?? "",
			userSub: "u2",
		};
		const keyRef: SecretRef = {
			table: "llm_keys",
			column: "secret",
			rowId: "u1",
			userSub: "u1",
		};

		// Written under the old key, plus one under a key nobody has any more.
		setKeys(lostKey);
		const lostSecret = await encryptSecret(lostRef, "gone");
		setKeys(oldKey);
		await t.db
			.update(mailboxes)
			.set({ secret: await encryptSecret(boxRef, "imap-password") })
			.where(eq(mailboxes.id, boxRef.rowId));
		await t.db
			.update(mailboxes)
			.set({ secret: lostSecret })
			.where(eq(mailboxes.id, lostRef.rowId));
		await t.db.insert(llmKeys).values({
			userSub: "u1",
			kind: "anthropic",
			model: "claude",
			secret: await encryptSecret(keyRef, "sk-test"),
			checkedAt: new Date(),
		});

		setKeys(newKey, oldKey);
		expect(await rekeyCredentials(t.db)).toEqual({
			rewritten: 2,
			remainingOnOldKey: 1,
		});
		expect(await rekeyCredentials(t.db)).toEqual({
			rewritten: 0,
			remainingOnOldKey: 1,
		});

		// Without the previous key, the rewritten rows still open.
		setKeys(newKey);
		const [boxRow] = await t.db
			.select({ secret: mailboxes.secret })
			.from(mailboxes)
			.where(eq(mailboxes.id, boxRef.rowId));
		const [keyRow] = await t.db
			.select({ secret: llmKeys.secret })
			.from(llmKeys)
			.where(eq(llmKeys.userSub, "u1"));
		expect(
			await decryptSecret(boxRef, boxRow?.secret ?? new Uint8Array()),
		).toBe("imap-password");
		expect(
			await decryptSecret(keyRef, keyRow?.secret ?? new Uint8Array()),
		).toBe("sk-test");
	});
});
