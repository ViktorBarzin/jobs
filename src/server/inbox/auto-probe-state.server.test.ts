/**
 * The Inbox side of Auto Probe on a real Postgres (spec 002
 * contracts/auto-probe.md): Cancel clears a schedule once and only on the
 * User's own waiting Draft (`autoprobe.cancel`); the cap count is the
 * User's rows with `auto_send_at` inside one local day
 * (`autoprobe.daily-cap`); Approval and Ignore clear `auto_send_at` and the
 * Approval records `sent_by`; the Inbox shows Fit and "Sends at".
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";

import { drafts, recruiterThreads } from "../db/schema.server";
import { seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import {
	autoProbeCountOnLocalDay,
	cancelAutoProbeFor,
} from "./auto-probe-state.server";
import {
	approveDraftFor,
	getThreadDetail,
	ignoreDraftFor,
	listInboxThreads,
} from "./inbox.server";

let database: TestDb;
let client: Bun.SQL;

beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("auto_probe_state");
	client = new Bun.SQL(database.url, { max: 1 });
}, 60_000);

afterAll(async () => {
	await client?.close();
	await database?.drop();
});

const SENDS_AT = new Date("2027-01-11T08:00:00.000Z");

async function scheduled(sub: string, at: Date | null = SENDS_AT) {
	const seeded = await seedThread(client, sub, { notify: false });
	await database.db
		.update(drafts)
		.set({ autoSendAt: at })
		.where(eq(drafts.id, seeded.draftId));
	return seeded;
}

async function draftRow(id: string) {
	const [row] = await database.db
		.select()
		.from(drafts)
		.where(eq(drafts.id, id));
	if (!row) throw new Error("no draft");
	return row;
}

const noJobs: JobSender = { send: async () => crypto.randomUUID() };

describe.skipIf(!testAdminUrl)("autoprobe.cancel: cancelAutoProbeFor", () => {
	test("autoprobe.cancel: a scheduled Auto Probe becomes a Draft waiting for Approval, once", async () => {
		const { draftId } = await scheduled("canceller");
		expect(await cancelAutoProbeFor(database.db, "canceller", draftId)).toEqual(
			{ ok: true },
		);
		const row = await draftRow(draftId);
		expect({ state: row.state, autoSendAt: row.autoSendAt }).toEqual({
			state: "waiting",
			autoSendAt: null,
		});
		expect(await cancelAutoProbeFor(database.db, "canceller", draftId)).toEqual(
			{ ok: false, reason: "not_scheduled" },
		);
	});

	test("autoprobe.cancel: a Draft never scheduled, or already sent, is not_scheduled and unchanged", async () => {
		const plain = await scheduled("plain", null);
		expect(
			await cancelAutoProbeFor(database.db, "plain", plain.draftId),
		).toEqual({ ok: false, reason: "not_scheduled" });
		const sent = await scheduled("sent-one");
		await database.db
			.update(drafts)
			.set({ state: "sent", sentBy: "auto_probe" })
			.where(eq(drafts.id, sent.draftId));
		expect(
			await cancelAutoProbeFor(database.db, "sent-one", sent.draftId),
		).toEqual({ ok: false, reason: "not_scheduled" });
		expect((await draftRow(sent.draftId)).autoSendAt).toEqual(SENDS_AT);
	});

	test("access.own-data-only: another User's Draft is 404 and keeps its schedule", async () => {
		const { draftId } = await scheduled("owner");
		const error = await cancelAutoProbeFor(
			database.db,
			"intruder",
			draftId,
		).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(404);
		expect((await draftRow(draftId)).autoSendAt).toEqual(SENDS_AT);
	});
});

describe.skipIf(!testAdminUrl)("autoprobe.daily-cap: the cap count", () => {
	test("autoprobe.daily-cap: counts the User's rows with auto_send_at inside the local day, scheduled and sent", async () => {
		// London, 2027-06-30 (BST): 2027-06-29T23:00Z to 2027-06-30T23:00Z.
		const inside = [
			"2027-06-29T23:00:00.000Z",
			"2027-06-30T12:00:00.000Z",
			"2027-06-30T22:59:59.000Z",
		];
		for (const at of inside) await scheduled("capped", new Date(at));
		const sent = await scheduled("capped", new Date("2027-06-30T09:00:00Z"));
		await database.db
			.update(drafts)
			.set({ state: "sent", sentBy: "auto_probe" })
			.where(eq(drafts.id, sent.draftId));
		// Outside the day, never scheduled, or another User's.
		await scheduled("capped", new Date("2027-06-29T22:59:59.000Z"));
		await scheduled("capped", new Date("2027-06-30T23:00:00.000Z"));
		await scheduled("capped", null);
		await scheduled("other-user", new Date("2027-06-30T12:00:00.000Z"));

		const noon = new Date("2027-06-30T11:00:00.000Z");
		expect(
			await autoProbeCountOnLocalDay(
				database.db,
				"capped",
				noon,
				"Europe/London",
			),
		).toBe(4);
		// The same instant is 2027-06-30 in New York too, but its day starts at 04:00Z.
		expect(
			await autoProbeCountOnLocalDay(
				database.db,
				"capped",
				noon,
				"America/New_York",
			),
		).toBe(4);
		expect(
			await autoProbeCountOnLocalDay(
				database.db,
				"capped",
				new Date("2027-06-29T12:00:00.000Z"),
				"America/New_York",
			),
		).toBe(2);
		// Inside a transaction, as scheduling counts it.
		await database.db.transaction(async (tx) => {
			expect(
				await autoProbeCountOnLocalDay(tx, "capped", noon, "Europe/London"),
			).toBe(4);
		});
	});

	test("autoprobe.cancel: a cancelled Auto Probe no longer counts toward the cap", async () => {
		const day = new Date("2027-07-05T12:00:00.000Z");
		const { draftId } = await scheduled("cancel-cap", day);
		expect(
			await autoProbeCountOnLocalDay(
				database.db,
				"cancel-cap",
				day,
				"Europe/London",
			),
		).toBe(1);
		await cancelAutoProbeFor(database.db, "cancel-cap", draftId);
		expect(
			await autoProbeCountOnLocalDay(
				database.db,
				"cancel-cap",
				day,
				"Europe/London",
			),
		).toBe(0);
	});
});

describe.skipIf(!testAdminUrl)("the Inbox and the Auto Probe columns", () => {
	test("draft.approval-required: Approval records sent_by approval and clears auto_send_at", async () => {
		const { draftId } = await scheduled("approver");
		const result = await approveDraftFor(
			database.db,
			"approver",
			{ draftId },
			{ jobs: noJobs, holdSeconds: 0 },
		);
		expect(result.ok).toBe(true);
		const row = await draftRow(draftId);
		expect({
			state: row.state,
			sentBy: row.sentBy,
			autoSendAt: row.autoSendAt,
		}).toEqual({ state: "sending", sentBy: "approval", autoSendAt: null });
	});

	test("draft.approve-edit-ignore: Ignore clears auto_send_at", async () => {
		const { draftId } = await scheduled("ignorer");
		expect(await ignoreDraftFor(database.db, "ignorer", draftId)).toEqual({
			ok: true,
		});
		const row = await draftRow(draftId);
		expect({ state: row.state, autoSendAt: row.autoSendAt }).toEqual({
			state: "ignored",
			autoSendAt: null,
		});
	});

	test("fit.label: the list and the thread show Fit, its reason and Sends at", async () => {
		const { threadId, draftId } = await scheduled("labelled");
		await database.db
			.update(recruiterThreads)
			.set({ fit: "maybe", fitReason: "Platform role; pay not stated." })
			.where(eq(recruiterThreads.id, threadId));
		const { threads } = await listInboxThreads(
			database.db,
			"labelled",
			"waiting",
		);
		expect(threads).toHaveLength(1);
		expect({
			fit: threads[0]?.fit,
			fitReason: threads[0]?.fitReason,
			autoSendAt: threads[0]?.draft?.autoSendAt,
		}).toEqual({
			fit: "maybe",
			fitReason: "Platform role; pay not stated.",
			autoSendAt: SENDS_AT.toISOString(),
		});
		const detail = await getThreadDetail(database.db, "labelled", threadId);
		expect({
			fit: detail.fit,
			fitReason: detail.fitReason,
			open: detail.draft?.autoSendAt,
			history: detail.drafts.find((d) => d.id === draftId)?.autoSendAt,
		}).toEqual({
			fit: "maybe",
			fitReason: "Platform role; pay not stated.",
			open: SENDS_AT.toISOString(),
			history: SENDS_AT.toISOString(),
		});
	});

	test("fit.no-brief: a thread with no Fit shows null and a Draft that needs Approval", async () => {
		await scheduled("unlabelled", null);
		const { threads } = await listInboxThreads(
			database.db,
			"unlabelled",
			"all",
		);
		expect({
			fit: threads[0]?.fit,
			fitReason: threads[0]?.fitReason,
			autoSendAt: threads[0]?.draft?.autoSendAt,
		}).toEqual({ fit: null, fitReason: null, autoSendAt: null });
	});
});
