/**
 * The Brief and the Auto Probe switch on a real Postgres (spec 002
 * contracts/auto-probe.md): `brief.edit`, `autoprobe.default-off`,
 * `autoprobe.switch-off`, `autoprobe.daily-cap`, `autoprobe.time-zone`, and
 * the agent operations `get_brief`, `save_brief` and `set_auto_probe`
 * answering as the server functions do (spec 003 `api.one-operation-set`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AuthUser } from "@viktorbarzin/auth";
import { eq } from "drizzle-orm";

import { autoProbeInput, briefInput } from "#/lib/brief";
import type { Caller } from "../agent/caller.server";
import type { OperationContext } from "../agent/operation.server";
import {
	getBriefOperation,
	saveBriefOperation,
	setAutoProbeOperation,
} from "../agent/ops/brief.ops.server";
import { drafts, profiles } from "../db/schema.server";
import { seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { getBrief, saveBrief, setAutoProbe } from "./brief.server";
import { getOrCreateProfile, saveProfile } from "./profile.server";
import { profileInput } from "./schemas";

let database: TestDb;
let client: Bun.SQL;

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("brief_test");
	client = new Bun.SQL(database.url, { max: 1 });
}, 60_000);

afterAll(async () => {
	await client?.close();
	await database?.drop();
});

const NOW = new Date("2027-01-12T10:00:00.000Z");
const brief = (text: string) => briefInput.parse({ brief: text });

async function profileRow(sub: string) {
	const [row] = await database.db
		.select()
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	return row;
}

async function draftRow(id: string) {
	const [row] = await database.db
		.select()
		.from(drafts)
		.where(eq(drafts.id, id));
	if (!row) throw new Error("no draft");
	return row;
}

function context(sub: string): OperationContext {
	const user: AuthUser = {
		sub,
		username: `${sub}@example.com`,
		via: "token",
		member: true,
		admin: false,
	};
	const caller: Caller = { user, sub, scope: "full", keyId: null };
	return {
		db: database.db,
		caller,
		jobs: { send: async () => crypto.randomUUID() },
		clock: { now: () => NOW },
		origin: "http://jobs.test",
	};
}

describe("brief.edit: the input", () => {
	test("brief.edit: up to 2,000 characters; empty clears", () => {
		expect(briefInput.parse({ brief: "x".repeat(2_000) }).brief).toHaveLength(
			2_000,
		);
		expect(briefInput.safeParse({ brief: "x".repeat(2_001) }).success).toBe(
			false,
		);
		expect(briefInput.parse({ brief: "  \n " }).brief).toBeNull();
	});

	test("autoprobe.daily-cap: the cap is 1 to 50", () => {
		expect(
			autoProbeInput.safeParse({ enabled: true, dailyCap: 0 }).success,
		).toBe(false);
		expect(
			autoProbeInput.safeParse({ enabled: true, dailyCap: 51 }).success,
		).toBe(false);
		expect(autoProbeInput.parse({ enabled: true, dailyCap: 50 }).dailyCap).toBe(
			50,
		);
	});
});

describe.skipIf(!testAdminUrl)("the Brief and Auto Probe", () => {
	test("autoprobe.default-off: a new User has no Brief, Auto Probe off, cap 10 and Europe/London", async () => {
		expect(await getBrief(database.db, "fresh", NOW)).toEqual({
			brief: null,
			autoProbe: { enabled: false, enabledAt: null, dailyCap: 10 },
			timeZone: "Europe/London",
			sentToday: 0,
		});
		await getOrCreateProfile(database.db, "fresh");
		const row = await profileRow("fresh");
		expect(row?.autoProbeEnabled).toBe(false);
		expect(row?.timeZone).toBe("Europe/London");
	});

	test("brief.edit: a saved Brief reads back, editable", async () => {
		await saveBrief(database.db, "writer", brief("  Staff roles only.  "));
		expect((await getBrief(database.db, "writer", NOW)).brief).toBe(
			"Staff roles only.",
		);
		await saveBrief(database.db, "writer", brief("Staff or Principal roles."));
		expect((await getBrief(database.db, "writer", NOW)).brief).toBe(
			"Staff or Principal roles.",
		);
	});

	test("autoprobe.default-off: without a Brief Auto Probe cannot be switched on", async () => {
		expect(
			await setAutoProbe(
				database.db,
				"nobrief",
				{ enabled: true, dailyCap: 10 },
				NOW,
			),
		).toEqual({ ok: false, reason: "no_brief" });
		const row = await profileRow("nobrief");
		expect(row?.autoProbeEnabled).toBe(false);
		expect(row?.autoProbeEnabledAt).toBeNull();
		// Off, with a new cap, needs no Brief.
		expect(
			await setAutoProbe(
				database.db,
				"nobrief",
				{ enabled: false, dailyCap: 4 },
				NOW,
			),
		).toEqual({ ok: true });
		expect((await profileRow("nobrief"))?.autoProbeDailyCap).toBe(4);
	});

	test("autoprobe.daily-cap: switching on records the time once and keeps it while on; the cap is the User's", async () => {
		await saveBrief(database.db, "switcher", brief("Staff roles."));
		expect(
			await setAutoProbe(
				database.db,
				"switcher",
				{ enabled: true, dailyCap: 25 },
				NOW,
			),
		).toEqual({ ok: true });
		const later = new Date(NOW.getTime() + 3_600_000);
		await setAutoProbe(
			database.db,
			"switcher",
			{ enabled: true, dailyCap: 3 },
			later,
		);
		expect((await getBrief(database.db, "switcher", later)).autoProbe).toEqual({
			enabled: true,
			enabledAt: NOW.toISOString(),
			dailyCap: 3,
		});
	});

	test("autoprobe.default-off: clearing the Brief switches Auto Probe off and every scheduled Auto Probe waits for Approval", async () => {
		const sub = "clearer";
		await saveBrief(database.db, sub, brief("Staff roles."));
		await setAutoProbe(database.db, sub, { enabled: true, dailyCap: 10 }, NOW);
		const scheduled = await seedThread(client, sub, { notify: false });
		const sent = await seedThread(client, sub, {
			notify: false,
			company: "Arcadia Labs",
		});
		const sendsAt = new Date("2027-01-12T11:00:00.000Z");
		await database.db
			.update(drafts)
			.set({ autoSendAt: sendsAt })
			.where(eq(drafts.id, scheduled.draftId));
		await database.db
			.update(drafts)
			.set({ autoSendAt: sendsAt, state: "sent", sentBy: "auto_probe" })
			.where(eq(drafts.id, sent.draftId));
		expect((await getBrief(database.db, sub, NOW)).sentToday).toBe(2);

		await saveBrief(database.db, sub, brief(""));
		const after = await getBrief(database.db, sub, NOW);
		expect(after.brief).toBeNull();
		expect(after.autoProbe.enabled).toBe(false);
		expect(after.autoProbe.enabledAt).toBeNull();
		const waiting = await draftRow(scheduled.draftId);
		expect({ state: waiting.state, autoSendAt: waiting.autoSendAt }).toEqual({
			state: "waiting",
			autoSendAt: null,
		});
		// A sent Auto Probe keeps its time (data-model: kept after the send).
		expect((await draftRow(sent.draftId)).autoSendAt).toEqual(sendsAt);
	});

	test("autoprobe.switch-off: switching off turns every scheduled Auto Probe into a waiting Draft", async () => {
		const sub = "switchoff";
		await saveBrief(database.db, sub, brief("Staff roles."));
		await setAutoProbe(database.db, sub, { enabled: true, dailyCap: 10 }, NOW);
		const { draftId } = await seedThread(client, sub, { notify: false });
		await database.db
			.update(drafts)
			.set({ autoSendAt: new Date("2027-01-12T11:00:00.000Z") })
			.where(eq(drafts.id, draftId));
		// Another User's schedule is untouched.
		const other = await seedThread(client, "bystander", { notify: false });
		await database.db
			.update(drafts)
			.set({ autoSendAt: new Date("2027-01-12T11:00:00.000Z") })
			.where(eq(drafts.id, other.draftId));

		expect(
			await setAutoProbe(
				database.db,
				sub,
				{ enabled: false, dailyCap: 10 },
				NOW,
			),
		).toEqual({ ok: true });
		expect((await draftRow(draftId)).autoSendAt).toBeNull();
		expect((await draftRow(other.draftId)).autoSendAt).not.toBeNull();
		expect((await profileRow(sub))?.autoProbeEnabled).toBe(false);
		expect((await profileRow(sub))?.brief).toBe("Staff roles.");
	});

	test("autoprobe.time-zone: the Profile stores an IANA time zone and refuses anything else", async () => {
		expect(profileInput.shape.timeZone.safeParse("Not/AZone").success).toBe(
			false,
		);
		expect(profileInput.shape.timeZone.safeParse("+01:00").success).toBe(false);
		const values = profileInput.parse({
			level: "staff",
			currentPayGbp: null,
			floorGbp: null,
			targetLocations: [],
			stack: [],
			probeTemplate: "Hi",
			digestEnabled: true,
			timeZone: "America/New_York",
		});
		await saveProfile(database.db, "zoned", values);
		expect((await getBrief(database.db, "zoned", NOW)).timeZone).toBe(
			"America/New_York",
		);
		// Omitted keeps the stored one.
		const { timeZone: _omit, ...rest } = values;
		await saveProfile(database.db, "zoned", rest);
		expect((await getProfile("zoned")).timeZone).toBe("America/New_York");
	});
});

async function getProfile(sub: string) {
	return getOrCreateProfile(database.db, sub);
}

describe.skipIf(!testAdminUrl)("the Brief operations", () => {
	test("api.one-operation-set: get_brief answers as getBrief", async () => {
		const sub = "op-reader";
		await saveBrief(database.db, sub, brief("Infra roles."));
		const ctx = context(sub);
		expect(await getBriefOperation.run(ctx, {})).toEqual(
			await getBrief(database.db, sub, NOW),
		);
		expect(
			getBriefOperation.output.parse(await getBriefOperation.run(ctx, {})),
		).toBeTruthy();
	});

	test("api.one-operation-set: save_brief writes as saveBrief", async () => {
		const sub = "op-writer";
		const ctx = context(sub);
		expect(
			await saveBriefOperation.run(
				ctx,
				saveBriefOperation.input.parse({ brief: "Platform roles." }),
			),
		).toEqual({ ok: true });
		expect((await getBrief(database.db, sub, NOW)).brief).toBe(
			"Platform roles.",
		);
	});

	test("api.one-operation-set: set_auto_probe answers as setAutoProbe, no_brief included", async () => {
		const sub = "op-switch";
		const ctx = context(sub);
		expect(
			await setAutoProbeOperation.run(ctx, { enabled: true, dailyCap: 5 }),
		).toEqual({ ok: false, reason: "no_brief" });
		await saveBrief(database.db, sub, brief("Platform roles."));
		expect(
			await setAutoProbeOperation.run(ctx, { enabled: true, dailyCap: 5 }),
		).toEqual({ ok: true });
		expect((await getBrief(database.db, sub, NOW)).autoProbe).toEqual({
			enabled: true,
			enabledAt: NOW.toISOString(),
			dailyCap: 5,
		});
	});
});
