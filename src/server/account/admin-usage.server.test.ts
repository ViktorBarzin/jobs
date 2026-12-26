/**
 * The Admin's usage view (`access.single-admin`): counts across Users, the
 * LLM calls and Drafts of the chosen window only, and no User's `sub`,
 * address or content anywhere in the answer.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { seedOnboarded, seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { loadAdminUsage } from "./admin-usage.server";

let database: TestDb;
let client: Bun.SQL;
const NOW = new Date("2026-12-20T12:00:00Z");

beforeAll(async () => {
	if (!testAdminUrl) return;
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x34).toString("base64");
	database = await createTestDb("admin_usage_test");
	client = new Bun.SQL(database.url, { max: 1 });
	for (const sub of ["sub-ana", "sub-ben"]) {
		await client`
			insert into member_checks (sub, username, member, admin, source, checked_at)
			values (${sub}, ${`${sub}@example.com`}, true, false, 'id_token', now())`;
		await seedOnboarded(client, sub, { llm: "own" });
		await seedThread(client, sub, { notify: false });
	}
	await client`
		insert into member_checks (sub, username, member, admin, source, checked_at)
		values ('sub-out', 'out@example.com', false, false, 'id_token', now())`;
	await client`
		insert into mailboxes (user_sub, kind, address, status)
		values ('sub-ana', 'gmail', 'ana@gmail.example', 'connected'),
			('sub-ben', 'gmail', 'ben@gmail.example', 'disconnected')`;
	await client`insert into google_grant_ledger (google_account_hash) values (${"b".repeat(64)}), (${"c".repeat(64)})`;
	await client`update drafts set created_at = ${NOW}`;
	await client`
		insert into llm_usage (user_sub, purpose, backend, model, ok, latency_ms, at)
		values ('sub-ana', 'classify', 'anthropic', 'm', true, 5, ${new Date(NOW.getTime() - 86_400_000)}),
			('sub-ben', 'classify', 'anthropic', 'm', true, 5, ${new Date(NOW.getTime() - 2 * 86_400_000)}),
			('sub-ben', 'research', 'anthropic', 'm', false, 5, ${new Date(NOW.getTime() - 3 * 86_400_000)}),
			('sub-ana', 'extract', 'house', 'haiku', true, 5, ${new Date(NOW.getTime() - 20 * 86_400_000)})`;
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await client?.close();
	await database?.drop();
	delete process.env.APP_ENCRYPTION_KEY;
});

describe.skipIf(!testAdminUrl)("adminUsage", () => {
	test("access.single-admin: counts only, for the chosen window", async () => {
		const week = await loadAdminUsage(database.db, 7, NOW);
		expect(week).toEqual({
			days: 7,
			users: 2,
			mailboxes: { gmail: 1, imap: 2 },
			googleGrants: 2,
			llmCalls: [
				{ backend: "anthropic", purpose: "classify", ok: true, count: 2 },
				{ backend: "anthropic", purpose: "research", ok: false, count: 1 },
			],
			drafts: { waiting: 2, sent: 0, ignored: 0, failed: 0 },
		});
		const month = await loadAdminUsage(database.db, 30, NOW);
		expect(month.llmCalls).toContainEqual({
			backend: "house",
			purpose: "extract",
			ok: true,
			count: 1,
		});
		const text = JSON.stringify([week, month]);
		for (const leak of ["sub-ana", "sub-ben", "@", "Helix", "Priya"])
			expect(text).not.toContain(leak);
	});
});
