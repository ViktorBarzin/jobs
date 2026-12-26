/**
 * Profile, Digest and privacy (contracts/server-functions.md): the first
 * read creates the default Profile with DEFAULT_PROBE_TEMPLATE, saves keep
 * to the ranges of data-model.md, a template missing a topic saves with a
 * warning, and the Digest switch and privacy acceptance stick.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import { memberChecks, profiles } from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { createLlmProvider } from "../llm/provider.server";
import { loadMe } from "../me.server";
import {
	acceptPrivacy,
	getOrCreateProfile,
	recordDevMember,
	saveProfile,
	setDigest,
} from "./profile.server";
import { type ProfileInput, profileInput } from "./schemas";

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("profile_test");
});
afterAll(async () => {
	await database?.drop();
});

const FULL: ProfileInput = {
	level: "staff",
	currentPayGbp: 182_000,
	floorGbp: 215_000,
	targetLocations: ["london", "remote_uk"],
	stack: ["TypeScript", "Postgres", "Kubernetes"],
	probeTemplate: DEFAULT_PROBE_TEMPLATE,
	digestEnabled: true,
};

describe("profile.fields: input ranges", () => {
	test("a full Profile parses", () => {
		expect(profileInput.parse(FULL)).toEqual({
			level: "staff",
			currentPayGbp: 182_000,
			floorGbp: 215_000,
			targetLocations: ["london", "remote_uk"],
			stack: ["TypeScript", "Postgres", "Kubernetes"],
			probeTemplate: DEFAULT_PROBE_TEMPLATE,
			digestEnabled: true,
		});
	});

	test.each([
		["a Floor over £10,000,000", { floorGbp: 10_000_001 }],
		["a negative current pay", { currentPayGbp: -1 }],
		["an unknown level", { level: "wizard" }],
		[
			"11 target locations",
			{ targetLocations: Array.from({ length: 11 }, (_, i) => `city-${i}`) },
		],
		[
			"31 stack items",
			{ stack: Array.from({ length: 31 }, (_, i) => `tool${i}`) },
		],
		["an empty template", { probeTemplate: "   " }],
		["an unknown time zone", { timeZone: "Mars/Olympus" }],
		["a UTC offset for a time zone", { timeZone: "+01:00" }],
	])("refuses %s", (_name, change) => {
		expect(profileInput.safeParse({ ...FULL, ...change }).success).toBe(false);
	});

	test("autoprobe.time-zone: a time zone is optional and must be an IANA name", () => {
		expect(profileInput.parse(FULL).timeZone).toBeUndefined();
		expect(
			profileInput.parse({ ...FULL, timeZone: " Europe/Sofia " }).timeZone,
		).toBe("Europe/Sofia");
	});

	test("the edges are allowed: £0, £10,000,000, 10 locations, 30 stack items", () => {
		expect(
			profileInput.safeParse({
				...FULL,
				currentPayGbp: 0,
				floorGbp: 10_000_000,
				targetLocations: Array.from({ length: 10 }, (_, i) => `city-${i}`),
				stack: Array.from({ length: 30 }, (_, i) => `tool${i}`),
			}).success,
		).toBe(true);
	});
});

describe.skipIf(!testAdminUrl)("the Profile row", () => {
	test("draft.probe-template: the first read creates the default Profile with the default template", async () => {
		const profile = await getOrCreateProfile(database.db, "new-sub");
		expect(profile).toEqual({
			level: null,
			currentPayGbp: null,
			floorGbp: null,
			targetLocations: [],
			stack: [],
			probeTemplate: DEFAULT_PROBE_TEMPLATE,
			digestEnabled: true,
			timeZone: "Europe/London",
		});
		// Reading again does not reset it.
		await saveProfile(database.db, "new-sub", profileInput.parse(FULL));
		expect((await getOrCreateProfile(database.db, "new-sub")).level).toBe(
			"staff",
		);
	});

	test("profile.fields: a save stores level, current pay, Floor, target locations and stack", async () => {
		const result = await saveProfile(
			database.db,
			"saver",
			profileInput.parse(FULL),
		);
		expect(result).toEqual({ ok: true, missingTopics: [] });
		expect(await getOrCreateProfile(database.db, "saver")).toEqual({
			level: "staff",
			currentPayGbp: 182_000,
			floorGbp: 215_000,
			targetLocations: ["london", "remote_uk"],
			stack: ["TypeScript", "Postgres", "Kubernetes"],
			probeTemplate: DEFAULT_PROBE_TEMPLATE,
			digestEnabled: true,
			timeZone: "Europe/London",
		});
	});

	test("autoprobe.time-zone: a save stores the time zone; one without it keeps the stored zone", async () => {
		await saveProfile(
			database.db,
			"zoned",
			profileInput.parse({ ...FULL, timeZone: "America/New_York" }),
		);
		expect((await getOrCreateProfile(database.db, "zoned")).timeZone).toBe(
			"America/New_York",
		);
		await saveProfile(
			database.db,
			"zoned",
			profileInput.parse({ ...FULL, floorGbp: 220_000 }),
		);
		const after = await getOrCreateProfile(database.db, "zoned");
		expect(after.timeZone).toBe("America/New_York");
		expect(after.floorGbp).toBe(220_000);
	});

	test("draft.probe-template: a template that drops topics is saved, with a warning naming them", async () => {
		const template =
			"Hi {recruiter_first_name},\n\nWhat is the pay band?\n\nThanks";
		const result = await saveProfile(
			database.db,
			"terse",
			profileInput.parse({ ...FULL, probeTemplate: template }),
		);
		expect(result).toEqual({
			ok: true,
			missingTopics: ["level", "location", "team"],
		});
		expect((await getOrCreateProfile(database.db, "terse")).probeTemplate).toBe(
			template,
		);
	});

	test("digest.opt-out: setDigest switches the Digest off and on", async () => {
		await setDigest(database.db, "digester", false);
		expect(
			(await getOrCreateProfile(database.db, "digester")).digestEnabled,
		).toBe(false);
		await setDigest(database.db, "digester", true);
		expect(
			(await getOrCreateProfile(database.db, "digester")).digestEnabled,
		).toBe(true);
	});

	test("access.privacy-page: acceptPrivacy sets privacy_accepted_at once and getMe sees it", async () => {
		const user = {
			sub: "reader",
			username: "reader@example.com",
			admin: false,
		};
		expect((await loadMe(database.db, user)).privacyAccepted).toBe(false);
		const first = new Date("2026-12-26T09:00:00Z");
		await acceptPrivacy(database.db, "reader", first);
		await acceptPrivacy(
			database.db,
			"reader",
			new Date("2026-12-27T09:00:00Z"),
		);
		const [row] = await database.db
			.select({ at: profiles.privacyAcceptedAt })
			.from(profiles)
			.where(eq(profiles.userSub, "reader"));
		expect(row?.at).toEqual(first);
		const me = await loadMe(database.db, user);
		expect(me.privacyAccepted).toBe(true);
		// No level yet: onboarding still owes the Profile.
		expect(me.hasProfile).toBe(false);
	});

	test("access.own-data-only: a save touches only the caller's row", async () => {
		await saveProfile(database.db, "alice", profileInput.parse(FULL));
		await saveProfile(
			database.db,
			"bob",
			profileInput.parse({ ...FULL, floorGbp: 90_000, level: "senior" }),
		);
		expect((await getOrCreateProfile(database.db, "alice")).floorGbp).toBe(
			215_000,
		);
	});
});

describe.skipIf(!testAdminUrl)("llm.admin-house-model: the dev user", () => {
	const at = new Date("2026-12-26T09:00:00Z");
	const house = { url: "http://agent:8080", token: "t" };

	test("the dev user's Admin reaches the worker: forUser gives the house model", async () => {
		const provider = createLlmProvider({
			db: database.db,
			clock: { now: () => at },
			house,
		});
		expect(await provider.forUser("me")).toBeNull();
		await recordDevMember(
			database.db,
			{ via: "dev", sub: null, username: "me", admin: true },
			at,
		);
		expect((await provider.forUser("me"))?.backend).toBe("house");
	});

	test("a real sign-in writes no member_checks row here", async () => {
		await recordDevMember(
			database.db,
			{ via: "session", sub: "real-sub", username: "real", admin: true },
			at,
		);
		const rows = await database.db
			.select()
			.from(memberChecks)
			.where(eq(memberChecks.sub, "real-sub"));
		expect(rows).toHaveLength(0);
	});
});
