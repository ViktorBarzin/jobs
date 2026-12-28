/**
 * Profile, Digest and privacy (contracts/server-functions.md): the first
 * read creates the default Profile with DEFAULT_PROBE_TEMPLATE, saves keep
 * to the ranges of data-model.md, a template without `{topics}` saves with
 * a warning, and the Digest switch and privacy acceptance stick.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import { DEFAULT_PROBE_TOPICS, type ProbeTopics } from "#/lib/probe-topics";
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

const LONDON = {
	id: "city:2643743",
	kind: "city",
	label: "London, United Kingdom",
} as const;
const REMOTE_UK = {
	id: "remote:GB",
	kind: "remote",
	label: "Remote, United Kingdom",
} as const;

const FULL: ProfileInput = {
	level: "staff",
	currentPayGbp: 182_000,
	floorGbp: 215_000,
	targetPlaces: [LONDON.id, REMOTE_UK.id],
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
			targetPlaces: [LONDON.id, REMOTE_UK.id],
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
			{ targetPlaces: Array.from({ length: 11 }, (_, i) => `city:${i}`) },
		],
		["a location bucket for a Place", { targetPlaces: ["london"] }],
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
				targetPlaces: Array.from({ length: 10 }, (_, i) => `city:${i}`),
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
			targetPlaces: [],
			stack: [],
			probeTemplate: DEFAULT_PROBE_TEMPLATE,
			digestEnabled: true,
			timeZone: "Europe/London",
			probeTopics: DEFAULT_PROBE_TOPICS,
		});
		// Reading again does not reset it.
		await saveProfile(database.db, "new-sub", profileInput.parse(FULL));
		expect((await getOrCreateProfile(database.db, "new-sub")).level).toBe(
			"staff",
		);
	});

	test("profile.fields, profile.location-search: a save stores level, current pay, Floor, target Places and stack; the Profile shows each Place's label", async () => {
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
			targetPlaces: [LONDON, REMOTE_UK],
			stack: ["TypeScript", "Postgres", "Kubernetes"],
			probeTemplate: DEFAULT_PROBE_TEMPLATE,
			digestEnabled: true,
			timeZone: "Europe/London",
			probeTopics: DEFAULT_PROBE_TOPICS,
		});
	});

	test("profile.location-search: a save without targetPlaces keeps the stored ones; an unknown Place id is refused and saves nothing", async () => {
		await saveProfile(database.db, "places-saver", profileInput.parse(FULL));
		await saveProfile(
			database.db,
			"places-saver",
			profileInput.parse({
				...FULL,
				targetPlaces: undefined,
				level: "principal",
			}),
		);
		const kept = await getOrCreateProfile(database.db, "places-saver");
		expect(kept.level).toBe("principal");
		expect(kept.targetPlaces).toEqual([LONDON, REMOTE_UK]);

		await expect(
			saveProfile(
				database.db,
				"places-saver",
				profileInput.parse({
					...FULL,
					level: "senior",
					targetPlaces: ["city:1", LONDON.id],
				}),
			),
		).rejects.toThrow("not a Place: city:1");
		const after = await getOrCreateProfile(database.db, "places-saver");
		expect(after.level).toBe("principal");
		expect(after.targetPlaces).toEqual([LONDON, REMOTE_UK]);
	});

	test("profile.probe-topics: a save stores the ticks and own lines; one without them keeps the stored ones", async () => {
		const result = await saveProfile(
			database.db,
			"topics-saver",
			profileInput.parse({
				...FULL,
				probeTopics: {
					ticked: ["team", "level", "pay_band", "ai_tooling"],
					own: ["  whether the team works in Rust  ", ""],
				},
			}),
		);
		expect(result).toEqual({ ok: true, missingTopics: [] });
		const stored: ProbeTopics = {
			ticked: ["pay_band", "level", "team", "ai_tooling"],
			own: ["whether the team works in Rust"],
		};
		expect(
			(await getOrCreateProfile(database.db, "topics-saver")).probeTopics,
		).toEqual(stored);
		await saveProfile(
			database.db,
			"topics-saver",
			profileInput.parse({ ...FULL, level: "principal" }),
		);
		const after = await getOrCreateProfile(database.db, "topics-saver");
		expect([after.level, after.probeTopics]).toEqual(["principal", stored]);
	});

	test("profile.probe-topics: an own line stating a number about the User is refused against the pay and Floor being saved, and nothing is saved", async () => {
		await saveProfile(database.db, "topics-leak", profileInput.parse(FULL));
		// 250k is far from the stored Floor (215k) but within 5% of the new one.
		const refused = await saveProfile(
			database.db,
			"topics-leak",
			profileInput.parse({
				...FULL,
				level: "principal",
				floorGbp: 255_000,
				probeTopics: {
					ticked: ["level"],
					own: ["whether the team works in Rust", "could it reach 250000?"],
				},
			}),
		);
		expect(refused).toEqual({
			ok: false,
			refused: [{ index: 1, message: expect.stringContaining("Own line 2") }],
		});
		const unchanged = await getOrCreateProfile(database.db, "topics-leak");
		expect([
			unchanged.level,
			unchanged.floorGbp,
			unchanged.probeTopics,
		]).toEqual(["staff", 215_000, DEFAULT_PROBE_TOPICS]);

		// A stored own line is checked again when a save moves the Floor near it.
		await saveProfile(
			database.db,
			"topics-leak",
			profileInput.parse({
				...FULL,
				probeTopics: { ticked: [], own: ["is 300000 the top of the band?"] },
			}),
		);
		expect(
			await saveProfile(
				database.db,
				"topics-leak",
				profileInput.parse({ ...FULL, floorGbp: 300_000 }),
			),
		).toMatchObject({ ok: false });
		expect(
			(await getOrCreateProfile(database.db, "topics-leak")).floorGbp,
		).toBe(215_000);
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

	test("draft.topics-placeholder: a template without {topics} is saved, with a warning", async () => {
		const template =
			"Hi {recruiter_first_name},\n\nWhat are the pay band, level, location and team?\n\nKind regards";
		const result = await saveProfile(
			database.db,
			"terse",
			profileInput.parse({ ...FULL, probeTemplate: template }),
		);
		expect(result).toEqual({ ok: true, missingTopics: ["topics"] });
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
