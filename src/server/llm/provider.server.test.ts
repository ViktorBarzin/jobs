/**
 * The real provider (quickstart Q8): the Admin gets the house back end, a
 * User with an LLM Key gets their own decrypted key, anyone else null; each
 * call of a User writes one `llm_usage` row, and the key check writes none.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { encryptSecret } from "../crypto.server";
import { llmKeys, llmUsage, memberChecks } from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { fixtureResolver } from "../mail/hosts.server";
import { baseUrlProblem } from "./base-url.server";
import { stripFences } from "./json.server";
import { createLlmProvider, llmKeyRef } from "./provider.server";
import { fixtureFetch, okAnswer } from "./testing.server";

const clock = { now: () => new Date("2026-12-26T09:00:00Z") };
const house = { url: "http://agent:8080", token: "house-token" };
const KEY_CHECK = {
	purpose: "key_check",
	system: "s",
	user: "u",
	maxTokens: 16,
} as const;

let database: TestDb;
const savedKey = process.env.APP_ENCRYPTION_KEY;
beforeAll(async () => {
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x3c).toString("base64");
	if (!testAdminUrl) return;
	database = await createTestDb("llm_provider_test");
});
afterAll(async () => {
	if (savedKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
	else process.env.APP_ENCRYPTION_KEY = savedKey;
	await database?.drop();
});

async function seedMember(sub: string, admin: boolean) {
	await database.db.insert(memberChecks).values({
		sub,
		username: sub,
		member: true,
		admin,
		source: "api",
		checkedAt: new Date(),
	});
}

describe.skipIf(!testAdminUrl)("forUser", () => {
	test("llm.admin-house-model: the Admin, with no llm_keys row, gets the house back end", async () => {
		await seedMember("admin-sub", true);
		const http = fixtureFetch(okAnswer("house", "{}"));
		const provider = createLlmProvider({
			db: database.db,
			clock,
			fetch: http.fetch,
			resolver: fixtureResolver,
			house,
		});
		const llm = await provider.forUser("admin-sub");
		expect(llm?.backend).toBe("house");
		await llm?.complete({ ...KEY_CHECK, purpose: "classify" });
		expect(http.sent[0]?.url).toBe("http://agent:8080/v1/chat/completions");
		expect(http.sent[0]?.body.no_tools).toBe(true);
	});

	test("llm.user-key: a User gets their own decrypted key, and each call writes one llm_usage row", async () => {
		await seedMember("keyed-sub", false);
		await database.db.insert(llmKeys).values({
			userSub: "keyed-sub",
			kind: "openai_compatible",
			baseUrl: "https://api.groq.com/openai/v1",
			model: "openai/gpt-oss-120b",
			secret: await encryptSecret(llmKeyRef("keyed-sub"), "gsk-users-own"),
			checkedAt: new Date(),
		});
		const http = fixtureFetch(okAnswer("openai_compatible", "{}"), {
			status: 401,
			body: { error: { message: "Invalid API Key", code: "invalid_api_key" } },
		});
		const provider = createLlmProvider({
			db: database.db,
			clock,
			fetch: http.fetch,
			resolver: fixtureResolver,
			house,
		});
		const llm = await provider.forUser("keyed-sub");
		expect(llm?.backend).toBe("openai_compatible");
		await llm?.complete({ ...KEY_CHECK, purpose: "extract" });
		await llm?.complete({ ...KEY_CHECK, purpose: "classify" }).catch(() => {});
		expect(http.sent[0]?.headers.authorization).toBe("Bearer gsk-users-own");
		const rows = await database.db
			.select()
			.from(llmUsage)
			.where(eq(llmUsage.userSub, "keyed-sub"))
			.orderBy(llmUsage.id);
		expect(
			rows.map((r) => [r.purpose, r.backend, r.model, r.ok, r.errorClass]),
		).toEqual([
			["extract", "openai_compatible", "openai/gpt-oss-120b", true, null],
			["classify", "openai_compatible", "openai/gpt-oss-120b", false, "auth"],
		]);
		expect(rows[0]?.at).toEqual(clock.now());
	});

	test("llm.no-key-no-mail: a User with no key, or no member_checks row, gets null", async () => {
		await seedMember("plain-sub", false);
		const provider = createLlmProvider({ db: database.db, clock, house });
		expect(await provider.forUser("plain-sub")).toBeNull();
		expect(await provider.forUser("stranger-sub")).toBeNull();
	});

	test("forBackend, the key check, writes no llm_usage row of its own", async () => {
		const before = await database.db.select().from(llmUsage);
		const http = fixtureFetch(okAnswer("anthropic", '{"ok":true}'));
		const provider = createLlmProvider({
			db: database.db,
			clock,
			fetch: http.fetch,
			resolver: fixtureResolver,
			house,
		});
		const llm = provider.forBackend({
			kind: "anthropic",
			apiKey: "sk-ant-new",
			model: "claude-haiku-4-5",
		});
		expect(await llm.complete(KEY_CHECK)).toBe('{"ok":true}');
		expect(await database.db.select().from(llmUsage)).toHaveLength(
			before.length,
		);
	});

	test("the Admin without CLAUDE_AGENT_URL fails loudly instead of reading mail with nothing", async () => {
		const provider = createLlmProvider({ db: database.db, clock, house: null });
		await expect(provider.forUser("admin-sub")).rejects.toThrow(
			"CLAUDE_AGENT_URL",
		);
	});
});

describe("stripFences", () => {
	test.each([
		['```json\n{"a":1}\n```', '{"a":1}'],
		['```\n{"a":1}\n```', '{"a":1}'],
		['  {"a":1}  ', '{"a":1}'],
		['```JSON {"a":1}```', '{"a":1}'],
	])("%p", (input, expected) => {
		expect(stripFences(input)).toBe(expected);
	});
});

describe("llm.user-key: base URLs the key check may call", () => {
	test.each([
		"https://api.groq.com/openai/v1",
		"https://openrouter.ai/api/v1/",
		"https://integrate.api.nvidia.com/v1",
	])("%s is allowed", (url) => {
		expect(baseUrlProblem(url)).toBeNull();
	});

	test.each([
		["http://api.groq.com/openai/v1", "https://"],
		["https://localhost:8080/v1", "private network"],
		["https://10.0.0.5/v1", "private network"],
		["https://192.168.1.10/v1", "private network"],
		["https://169.254.169.254/latest", "private network"],
		["https://8.8.8.8/v1", "host name"],
		["https://[::1]/v1", "host name"],
		[
			"https://claude-agent.claude-agent.svc.cluster.local/v1",
			"private network",
		],
		["https://postgres/v1", "private network"],
		["https://user:pw@api.groq.com/v1", "key field"],
		["not a url", "not a URL"],
	])("%s is refused", (url, reason) => {
		expect(baseUrlProblem(url)).toContain(reason);
	});
});
