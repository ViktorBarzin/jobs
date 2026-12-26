/**
 * `getMe` (contracts/server-functions.md): the Admin has the house model,
 * a User with an LLM Key has their own, anyone else none (`llm.no-key-no-mail`);
 * Gmail connect closes at 100 Google accounts or with GMAIL_CONNECT=off.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from "bun:test";

import {
	googleGrantLedger,
	llmKeys,
	mailboxes,
	profiles,
} from "./db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "./fakes/test-database.server";
import {
	GOOGLE_USER_CAP,
	gmailConnectOpen,
	gmailConnectState,
	hasLlm,
	loadMe,
	subOf,
} from "./me.server";

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("me_test");
});
afterAll(async () => {
	await database?.drop();
});
afterEach(() => {
	delete process.env.GMAIL_CONNECT;
});

const user = (sub: string, admin = false) => ({
	sub,
	username: `${sub}@example.com`,
	admin,
});

test("subOf falls back to the username for the dev user", () => {
	expect(subOf({ sub: "abc", username: "x" })).toBe("abc");
	expect(subOf({ sub: null, username: "dev" })).toBe("dev");
});

describe.skipIf(!testAdminUrl)("loadMe", () => {
	test("a new User: no privacy, no Profile, no LLM Key, no mailboxes", async () => {
		expect(await loadMe(database.db, user("fresh"))).toEqual({
			sub: "fresh",
			username: "fresh@example.com",
			isAdmin: false,
			privacyAccepted: false,
			hasProfile: false,
			llm: "none",
			mailboxCount: 0,
			gmailConnectOpen: true,
			gmailConnect: "open",
		});
		expect(await hasLlm(database.db, user("fresh"))).toBe(false);
	});

	test("a set-up User: privacy accepted, Profile with a level, own key, connected mailboxes counted", async () => {
		await database.db.insert(profiles).values({
			userSub: "ready",
			level: "senior",
			privacyAcceptedAt: new Date(),
		});
		await database.db.insert(llmKeys).values({
			userSub: "ready",
			kind: "anthropic",
			model: "m",
			secret: new Uint8Array(40),
			checkedAt: new Date(),
		});
		await database.db.insert(mailboxes).values([
			{
				userSub: "ready",
				kind: "imap",
				address: "a@x.example",
				status: "connected",
			},
			{
				userSub: "ready",
				kind: "imap",
				address: "b@x.example",
				status: "error",
			},
			{
				userSub: "ready",
				kind: "gmail",
				address: "c@x.example",
				status: "disconnected",
			},
		]);
		const me = await loadMe(database.db, user("ready"));
		expect(me).toMatchObject({
			privacyAccepted: true,
			hasProfile: true,
			llm: "own",
			mailboxCount: 2,
		});
		expect(await hasLlm(database.db, user("ready"))).toBe(true);
	});

	test("the Admin has the house model and no key", async () => {
		const me = await loadMe(database.db, user("boss", true));
		expect(me).toMatchObject({ isAdmin: true, llm: "house" });
		expect(await hasLlm(database.db, user("boss", true))).toBe(true);
	});

	test("Gmail connect closes with GMAIL_CONNECT=off and at the 100-account cap", async () => {
		expect(await gmailConnectOpen(database.db)).toBe(true);
		process.env.GMAIL_CONNECT = "off";
		expect(await gmailConnectOpen(database.db)).toBe(false);
		expect(await gmailConnectState(database.db)).toBe("off");
		delete process.env.GMAIL_CONNECT;
		await database.db.insert(googleGrantLedger).values(
			Array.from({ length: GOOGLE_USER_CAP }, (_, i) => ({
				googleAccountHash: i.toString(16).padStart(64, "0"),
			})),
		);
		expect(await gmailConnectOpen(database.db)).toBe(false);
		expect((await loadMe(database.db, user("late"))).gmailConnectOpen).toBe(
			false,
		);
		expect(await gmailConnectState(database.db)).toBe("full");
	});
});
