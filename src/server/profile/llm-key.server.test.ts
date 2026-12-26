/**
 * The LLM Key (quickstart Q5 and Q7, key part): one test call before
 * saving; a refused key stores nothing and shows the provider's message; a
 * good key is stored encrypted and never returned; the Admin has none.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";

import { decryptSecret } from "../crypto.server";
import { llmKeys, llmUsage } from "../db/schema.server";
import { createFixtureLlm } from "../fakes/fixture-llm.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { llmKeyRef } from "../llm/provider.server";
import { deleteLlmKey, getLlmKey, saveLlmKey } from "./llm-key.server";
import { llmKeyInput } from "./schemas";

let database: TestDb;
const savedKey = process.env.APP_ENCRYPTION_KEY;
beforeAll(async () => {
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x4d).toString("base64");
	if (!testAdminUrl) return;
	database = await createTestDb("llm_key_test");
});
afterAll(async () => {
	if (savedKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
	else process.env.APP_ENCRYPTION_KEY = savedKey;
	await database?.drop();
});

const at = new Date("2026-12-26T09:00:00Z");

function deps() {
	const llm = createFixtureLlm({ db: null, stateDir: null });
	return { llm, deps: { llm, now: () => at } };
}

const GROQ = {
	kind: "openai_compatible",
	baseUrl: "https://api.groq.com/openai/v1/",
	apiKey: "gsk-good-key-123",
	model: "openai/gpt-oss-120b",
} as const;

describe("llm.user-key: input", () => {
	test("an Anthropic key needs no base URL; an OpenAI-compatible one does", () => {
		expect(
			llmKeyInput.safeParse({
				kind: "anthropic",
				apiKey: "sk-ant",
				model: "claude-haiku-4-5",
			}).success,
		).toBe(true);
		expect(
			llmKeyInput.safeParse({
				kind: "openai_compatible",
				apiKey: "k",
				model: "m",
			}).success,
		).toBe(false);
		expect(
			llmKeyInput.safeParse({ kind: "house", apiKey: "k", model: "m" }).success,
		).toBe(false);
	});
});

describe.skipIf(!testAdminUrl)("saveLlmKey", () => {
	test("llm.user-key: a key the provider refuses shows the provider's message and stores nothing", async () => {
		const { llm, deps: d } = deps();
		const result = await saveLlmKey(
			database.db,
			d,
			{ sub: "refused", admin: false },
			{ ...GROQ, apiKey: "fixture-refuse-abc123" },
		);
		expect(result).toEqual({
			ok: false,
			errorClass: "auth",
			message: expect.stringContaining("Incorrect API key provided"),
		});
		// Exactly one test call, and no key row.
		expect(llm.calls().map((c) => c.purpose)).toEqual(["key_check"]);
		expect(await getLlmKey(database.db, "refused")).toBeNull();
		const usage = await database.db
			.select()
			.from(llmUsage)
			.where(eq(llmUsage.userSub, "refused"));
		expect(usage.map((u) => [u.purpose, u.ok, u.errorClass])).toEqual([
			["key_check", false, "auth"],
		]);
	});

	test("llm.user-key: a working key is stored encrypted, with the base URL trimmed", async () => {
		const { llm, deps: d } = deps();
		expect(
			await saveLlmKey(database.db, d, { sub: "keyed", admin: false }, GROQ),
		).toEqual({ ok: true });
		expect(llm.calls()).toHaveLength(1);
		expect(await getLlmKey(database.db, "keyed")).toEqual({
			kind: "openai_compatible",
			baseUrl: "https://api.groq.com/openai/v1",
			model: "openai/gpt-oss-120b",
			checkedAt: at.toISOString(),
			lastError: null,
			lastErrorClass: null,
		});
		// mailbox.encrypted-credentials: the column holds no plain key.
		const [row] = await database.db
			.select()
			.from(llmKeys)
			.where(eq(llmKeys.userSub, "keyed"));
		if (!row) throw new Error("no row");
		expect(Buffer.from(row.secret).toString("latin1")).not.toContain(
			"gsk-good-key-123",
		);
		expect(await decryptSecret(llmKeyRef("keyed"), row.secret)).toBe(
			"gsk-good-key-123",
		);
	});

	test("mailbox.encrypted-credentials: getLlmKey's answer holds no key", async () => {
		const summary = await getLlmKey(database.db, "keyed");
		expect(JSON.stringify(summary)).not.toContain("gsk-good-key-123");
		expect(Object.keys(summary ?? {})).not.toContain("secret");
	});

	test("llm.user-key: a new key replaces the old one and clears its last error", async () => {
		await database.db
			.update(llmKeys)
			.set({ lastErrorClass: "auth", lastError: "old", lastErrorAt: at })
			.where(eq(llmKeys.userSub, "keyed"));
		const { deps: d } = deps();
		await saveLlmKey(
			database.db,
			d,
			{ sub: "keyed", admin: false },
			llmKeyInput.parse({
				kind: "anthropic",
				apiKey: "sk-ant-new",
				model: "claude-haiku-4-5",
			}),
		);
		expect(await getLlmKey(database.db, "keyed")).toMatchObject({
			kind: "anthropic",
			baseUrl: null,
			model: "claude-haiku-4-5",
			lastError: null,
			lastErrorClass: null,
		});
	});

	test("a base URL inside the homelab is refused before any call", async () => {
		const { llm, deps: d } = deps();
		const result = await saveLlmKey(
			database.db,
			d,
			{ sub: "prober", admin: false },
			{
				...GROQ,
				baseUrl: "https://claude-agent.claude-agent.svc.cluster.local/v1",
			},
		);
		expect(result).toMatchObject({ ok: false, errorClass: "base_url" });
		expect(llm.calls()).toHaveLength(0);
		expect(await getLlmKey(database.db, "prober")).toBeNull();
	});

	test("llm.admin-house-model: the Admin cannot save a key", async () => {
		const { llm, deps: d } = deps();
		const err = await saveLlmKey(
			database.db,
			d,
			{ sub: "the-admin", admin: true },
			GROQ,
		).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(403);
		expect(llm.calls()).toHaveLength(0);
	});

	test("llm.no-key-no-mail: deleteLlmKey removes the key", async () => {
		await deleteLlmKey(database.db, "keyed");
		expect(await getLlmKey(database.db, "keyed")).toBeNull();
		// Deleting again is fine.
		expect(await deleteLlmKey(database.db, "keyed")).toEqual({ ok: true });
	});
});
