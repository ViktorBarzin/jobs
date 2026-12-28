/**
 * Auto Probe on a real Postgres with the fixture LLM and the fixture clock
 * (spec 002 US3, contracts/auto-probe.md): scheduling in `thread.process`,
 * Cancel, the cap, the recheck in `runAutoProbe`, and the send through the
 * unchanged `draft.send`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { runMigrations } from "@viktorbarzin/pg";
import { createTestDatabase } from "@viktorbarzin/pg/testing";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { app } from "#/app.config";

import { drafts, profiles } from "../db/schema.server";
import { setFixtureClock } from "../fakes/clock.server";
import { LLM_ERRORS, scriptLlmErrors } from "../fakes/fixture-llm.server";
import { readSmtpOutbox } from "../fakes/fixture-smtp.server";
import { DRIZZLE, migrationsBefore } from "../fakes/migrations-before.server";
import { testAdminUrl } from "../fakes/test-database.server";
import {
	autoProbeCountOnLocalDay,
	cancelAutoProbeFor,
} from "../inbox/auto-probe-state.server";
import {
	AUTO_PROBE_LOST_AFTER_MS,
	recoverLostAutoProbes,
	runAutoProbe,
} from "./auto-probe.server";
import { processThread } from "./process.server";
import { sendDraft } from "./send.server";
import { createWorld, deliver, seedUser, type World } from "./testing.server";

/** Tuesday 29 December 2026, 10:12 in London (GMT). */
const TUE = new Date("2026-12-29T10:12:00Z");
const TUE_1112 = new Date("2026-12-29T11:12:00Z");
const BRIEF =
	"Looking for Staff roles. Fit: AI labs and trading firms. Maybe: any other company.";

let world: World;
beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createWorld("drafts_auto_probe");
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

function at(now: Date) {
	setFixtureClock(world.stateDir, now);
}

async function autoProbeUser(
	sub: string,
	options: { dailyCap?: number; enabledAt?: Date } = {},
) {
	at(TUE);
	return seedUser(world, sub, {
		brief: BRIEF,
		autoProbe: {
			enabledAt: options.enabledAt ?? new Date(TUE.getTime() - 86_400_000),
			...(options.dailyCap ? { dailyCap: options.dailyCap } : {}),
		},
	});
}

async function draftOf(threadId: string) {
	const [draft] = await world.db
		.select()
		.from(drafts)
		.where(eq(drafts.threadId, threadId));
	if (!draft) throw new Error("no Draft");
	return draft;
}

/** Delivers a mail at `now` and runs thread.process; returns the thread and its Draft. */
async function sorted(
	sub: string,
	mailboxId: string,
	mail: string,
	options: { now?: Date; origin?: "live" | "history" | "migrated" } = {},
) {
	const now = options.now ?? TUE;
	at(now);
	const delivered = await deliver(world, sub, mailboxId, mail, {
		now,
		...(options.origin ? { origin: options.origin } : {}),
	});
	const outcome = await processThread(world.deps, delivered);
	return { ...delivered, outcome, draft: await draftOf(delivered.threadId) };
}

function jobsFor(draftId: string, name: string) {
	return world.jobs.filter(
		(j) =>
			j.name === name &&
			(j.data as { draftId?: string } | null)?.draftId === draftId,
	);
}

describe.skipIf(!testAdminUrl)("Auto Probe scheduling", () => {
	test("autoprobe.send-window, autoprobe.eligible: a Fit thread sorted Tuesday 10:12 is scheduled for 11:12, with its job in the same transaction", async () => {
		const { mailboxId } = await autoProbeUser("ap-window");
		const { draft, outcome } = await sorted(
			"ap-window",
			mailboxId,
			"total-only",
		);
		expect(outcome).toMatchObject({
			draft: { kind: "probe", autoSendAt: TUE_1112 },
		});
		expect(draft.autoSendAt).toEqual(TUE_1112);
		expect(draft.state).toBe("waiting");
		expect(jobsFor(draft.id, "draft.auto-probe")).toEqual([
			{ name: "draft.auto-probe", data: { draftId: draft.id }, inTx: true },
		]);
	});

	test("autoprobe.send-window: a Maybe thread sorted Friday 18:30 sends Monday 08:00", async () => {
		const { mailboxId } = await autoProbeUser("ap-friday");
		const friday = new Date("2027-01-01T18:30:00Z");
		const { draft } = await sorted("ap-friday", mailboxId, "agency-no-band", {
			now: friday,
		});
		expect(draft.autoSendAt).toEqual(new Date("2027-01-04T08:00:00Z"));
	});

	test("autoprobe.eligible: History Scan, migrated and pre-switch mail are never scheduled", async () => {
		const { mailboxId } = await autoProbeUser("ap-origin");
		for (const origin of ["history", "migrated"] as const) {
			const { draft } = await sorted("ap-origin", mailboxId, "total-only", {
				origin,
			});
			expect(draft.kind).toBe("probe");
			expect(draft.autoSendAt).toBeNull();
		}
		const late = await autoProbeUser("ap-preswitch", {
			enabledAt: new Date(TUE.getTime() + 60_000),
		});
		const { draft } = await sorted(
			"ap-preswitch",
			late.mailboxId,
			"total-only",
		);
		expect(draft.autoSendAt).toBeNull();
		expect(jobsFor(draft.id, "draft.auto-probe")).toHaveLength(0);
	});

	test("autoprobe.model-text, draft.probe-refusals (US1 scenario 14): a Fit mail whose link the model copies gets the filled template, which waits for Approval", async () => {
		const { mailboxId } = await autoProbeUser("ap-injected");
		const { draft } = await sorted(
			"ap-injected",
			mailboxId,
			"injected-company",
		);
		expect(draft).toMatchObject({
			kind: "probe",
			source: "template",
			autoSendAt: null,
		});
		expect(draft.bodyGenerated).toStartWith(
			"Hi Sam,\n\nThank you for getting in touch about Staff ML Platform Engineer at Acme.",
		);
		expect(jobsFor(draft.id, "draft.auto-probe")).toHaveLength(0);
	});

	test("autoprobe.model-text, autoprobe.eligible: a Fit thread's model-written Probe Reply that passed every check is scheduled; the same thread's filled template never is", async () => {
		const { mailboxId } = await autoProbeUser("ap-model");
		const model = await sorted("ap-model", mailboxId, "agency-no-band");
		expect(model.draft).toMatchObject({ source: "model" });
		expect(model.draft.autoSendAt).toEqual(TUE_1112);
		const llmErrorUser = await autoProbeUser("ap-template");
		scriptLlmErrors(world.stateDir, [
			{ ...LLM_ERRORS.unavailable503, sub: "ap-template", purpose: "probe" },
		]);
		const template = await sorted(
			"ap-template",
			llmErrorUser.mailboxId,
			"agency-no-band",
		);
		expect(template.draft).toMatchObject({
			kind: "probe",
			source: "template",
			autoSendAt: null,
		});
		expect(template.draft.bodyGenerated).toContain(
			"Thank you for getting in touch about Staff Backend Engineer at Corvid Analytics",
		);
		expect(jobsFor(template.draft.id, "draft.auto-probe")).toHaveLength(0);
	});

	test("autoprobe.default-off: with Auto Probe off a Fit thread's Probe Reply waits for Approval", async () => {
		at(TUE);
		const { mailboxId } = await seedUser(world, "ap-off", { brief: BRIEF });
		const { draft } = await sorted("ap-off", mailboxId, "total-only");
		expect(draft.autoSendAt).toBeNull();
	});

	test("autoprobe.daily-cap: with 10 Auto Probes that day, the 11th waits for Approval", async () => {
		const { mailboxId } = await autoProbeUser("ap-cap");
		const times: (Date | null)[] = [];
		for (let i = 0; i < 11; i += 1) {
			const { draft } = await sorted("ap-cap", mailboxId, "total-only", {
				now: new Date(TUE.getTime() + i * 60_000),
			});
			times.push(draft.autoSendAt);
		}
		expect(times.slice(0, 10).every((t) => t !== null)).toBe(true);
		expect(times[10]).toBeNull();
	});
});

describe.skipIf(!testAdminUrl)("Auto Probe at send time", () => {
	test("autoprobe.send-path, outcome.auto-probe-in-window: at 11:12 the Auto Probe moves to sending with sent_by auto_probe and draft.send sends it in the thread", async () => {
		const { mailboxId } = await autoProbeUser("ap-send");
		const { draft, raw } = await sorted("ap-send", mailboxId, "total-only");
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({ sent: true });
		const moved = await draftOf(draft.threadId);
		expect(moved).toMatchObject({
			state: "sending",
			sentBy: "auto_probe",
			bodySent: draft.bodyGenerated,
			autoSendAt: TUE_1112,
		});
		expect(moved.approvedAt).not.toBeNull();
		expect(moved.outgoingMessageId).toEndWith("@candidate.example");
		expect(jobsFor(draft.id, "draft.send")).toEqual([
			{ name: "draft.send", data: { draftId: draft.id }, inTx: true },
		]);

		const before = readSmtpOutbox(world.stateDir).length;
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
		const sent = readSmtpOutbox(world.stateDir).slice(before);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.raw).toContain(`In-Reply-To: <${raw.messageId}>`);
		const done = await draftOf(draft.threadId);
		expect(done).toMatchObject({
			state: "sent",
			sentBy: "auto_probe",
			autoSendAt: TUE_1112,
		});
		// A second run finds nothing to send.
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "not_waiting",
		});
	});

	test("autoprobe.cancel, outcome.cancel-holds: a cancelled Auto Probe becomes a waiting Draft and never sends", async () => {
		const { mailboxId } = await autoProbeUser("ap-cancel");
		const { draft } = await sorted("ap-cancel", mailboxId, "total-only");
		expect(await cancelAutoProbeFor(world.db, "ap-cancel", draft.id)).toEqual({
			ok: true,
		});
		at(new Date(TUE_1112.getTime() + 60_000));
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "not_scheduled",
		});
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
			sentBy: null,
		});
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(0);
	});

	test("autoprobe.recheck: a Draft check that fails at send time leaves the Draft waiting", async () => {
		const { mailboxId } = await autoProbeUser("ap-check");
		const { draft } = await sorted("ap-check", mailboxId, "total-only");
		await world.db
			.update(drafts)
			.set({ bodyGenerated: `${draft.bodyGenerated}\n\nI am on £180k now.` })
			.where(eq(drafts.id, draft.id));
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "checks_failed",
		});
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
		});
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(0);
	});

	test("autoprobe.recheck, autoprobe.model-text: a scheduled Probe Reply whose text is not the model's waits for Approval at send time", async () => {
		const { mailboxId } = await autoProbeUser("ap-not-model");
		const { draft } = await sorted("ap-not-model", mailboxId, "total-only");
		await world.db
			.update(drafts)
			.set({ source: "template" })
			.where(eq(drafts.id, draft.id));
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "not_model_text",
		});
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
		});
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(0);
	});

	test("autoprobe.recheck: Auto Probe switched off before the send leaves the Draft waiting", async () => {
		const { mailboxId } = await autoProbeUser("ap-recheck-off");
		const { draft } = await sorted("ap-recheck-off", mailboxId, "total-only");
		await world.db
			.update(profiles)
			.set({ autoProbeEnabled: false })
			.where(eq(profiles.userSub, "ap-recheck-off"));
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "auto_probe_off",
		});
		expect((await draftOf(draft.threadId)).autoSendAt).toBeNull();
	});

	test("autoprobe.recheck, outcome.cap-held: a cap lowered after scheduling holds at send time", async () => {
		const { mailboxId } = await autoProbeUser("ap-cap-send", { dailyCap: 2 });
		const first = await sorted("ap-cap-send", mailboxId, "total-only");
		const second = await sorted("ap-cap-send", mailboxId, "agency-no-band", {
			now: new Date(TUE.getTime() + 60_000),
		});
		await world.db
			.update(profiles)
			.set({ autoProbeDailyCap: 1 })
			.where(eq(profiles.userSub, "ap-cap-send"));
		at(new Date(TUE_1112.getTime() + 120_000));
		expect(await runAutoProbe(world.deps, first.draft.id)).toEqual({
			sent: true,
		});
		expect(await runAutoProbe(world.deps, second.draft.id)).toEqual({
			sent: false,
			reason: "cap_reached",
		});
		expect(await draftOf(second.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
		});
	});

	test("autoprobe.recheck: an Auto Probe found before its time waits for Approval", async () => {
		const { mailboxId } = await autoProbeUser("ap-early");
		const { draft } = await sorted("ap-early", mailboxId, "total-only");
		at(new Date(TUE_1112.getTime() - 60_000));
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "not_due",
		});
		expect((await draftOf(draft.threadId)).autoSendAt).toBeNull();
	});

	test("autoprobe.send-window, outcome.auto-probe-in-window: a job that runs late, after 19:00, waits for Approval instead of sending at night", async () => {
		const { mailboxId } = await autoProbeUser("ap-late");
		const { draft } = await sorted("ap-late", mailboxId, "total-only");
		at(new Date("2026-12-29T19:30:00Z"));
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({
			sent: false,
			reason: "outside_window",
		});
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
			sentBy: null,
		});
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(0);
	});

	test("autoprobe.cancel: the recruiter writes again before the send, and the Auto Probe waits for Approval", async () => {
		const { mailboxId } = await autoProbeUser("ap-new-mail");
		// Before thread.process runs on the new message, the send itself sees it.
		const early = await sorted("ap-new-mail", mailboxId, "agency-no-band");
		await deliver(world, "ap-new-mail", mailboxId, "answer-no-number", {
			threadId: early.threadId,
			now: new Date(TUE.getTime() + 5 * 60_000),
		});
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, early.draft.id)).toEqual({
			sent: false,
			reason: "recruiter_wrote",
		});
		expect((await draftOf(early.threadId)).autoSendAt).toBeNull();

		// thread.process on the new message clears the schedule at once.
		const late = await sorted("ap-new-mail", mailboxId, "agency-no-band");
		expect(late.draft.autoSendAt).toEqual(TUE_1112);
		at(new Date(TUE.getTime() + 5 * 60_000));
		const reply = await deliver(
			world,
			"ap-new-mail",
			mailboxId,
			"answer-no-number",
			{ threadId: late.threadId, now: new Date(TUE.getTime() + 5 * 60_000) },
		);
		await processThread(world.deps, reply);
		expect(await draftOf(late.threadId)).toMatchObject({
			id: late.draft.id,
			state: "waiting",
			autoSendAt: null,
		});
	});

	test("autoprobe.probe-only, outcome.no-other-auto-send: after a sent Auto Probe the recruiter's answer gets a Follow-up Reply that waits for Approval", async () => {
		const { mailboxId } = await autoProbeUser("ap-follow-up");
		const { draft, threadId } = await sorted(
			"ap-follow-up",
			mailboxId,
			"agency-no-band",
		);
		at(TUE_1112);
		expect(await runAutoProbe(world.deps, draft.id)).toEqual({ sent: true });
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
		const answerAt = new Date(TUE_1112.getTime() + 30 * 60_000);
		at(answerAt);
		const reply = await deliver(
			world,
			"ap-follow-up",
			mailboxId,
			"answer-over-floor",
			{ threadId, now: answerAt },
		);
		const outcome = await processThread(world.deps, reply);
		expect(outcome).toMatchObject({
			draft: { kind: "follow_up", autoSendAt: null },
		});
		const [followUp] = await world.db
			.select()
			.from(drafts)
			.where(and(eq(drafts.threadId, threadId), eq(drafts.kind, "follow_up")));
		expect(followUp).toMatchObject({ state: "waiting", autoSendAt: null });
		if (!followUp) throw new Error("no Follow-up Reply");
		expect(jobsFor(followUp.id, "draft.auto-probe")).toHaveLength(0);
		// Even a Follow-up given a time by hand is never sent by the Auto Probe.
		await world.db
			.update(drafts)
			.set({ autoSendAt: answerAt })
			.where(eq(drafts.id, followUp.id));
		expect(await runAutoProbe(world.deps, followUp.id)).toEqual({
			sent: false,
			reason: "not_probe",
		});
	});

	test("an unknown Draft is not found", async () => {
		expect(await runAutoProbe(world.deps, crypto.randomUUID())).toEqual({
			sent: false,
			reason: "not_found",
		});
	});
});

describe.skipIf(!testAdminUrl)("Auto Probe whose job was lost", () => {
	test("autoprobe.send-path: draft.reconcile runs a due Auto Probe whose job failed, once the job's expiry has passed", async () => {
		const { mailboxId } = await autoProbeUser("ap-lost");
		const { draft } = await sorted("ap-lost", mailboxId, "total-only");
		at(new Date(TUE_1112.getTime() + AUTO_PROBE_LOST_AFTER_MS - 60_000));
		await recoverLostAutoProbes(world.deps);
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: TUE_1112,
		});
		at(new Date(TUE_1112.getTime() + AUTO_PROBE_LOST_AFTER_MS + 60_000));
		await recoverLostAutoProbes(world.deps);
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "sending",
			sentBy: "auto_probe",
		});
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(1);
	});

	test("autoprobe.recheck: a lost Auto Probe found after 19:00 waits for Approval and frees its slot of the day's cap", async () => {
		const { mailboxId } = await autoProbeUser("ap-lost-night");
		const { draft } = await sorted("ap-lost-night", mailboxId, "total-only");
		const night = new Date("2026-12-29T19:30:00Z");
		at(night);
		expect(
			await autoProbeCountOnLocalDay(
				world.db,
				"ap-lost-night",
				night,
				"Europe/London",
			),
		).toBe(1);
		await recoverLostAutoProbes(world.deps);
		expect(await draftOf(draft.threadId)).toMatchObject({
			state: "waiting",
			autoSendAt: null,
			sentBy: null,
		});
		expect(
			await autoProbeCountOnLocalDay(
				world.db,
				"ap-lost-night",
				night,
				"Europe/London",
			),
		).toBe(0);
		expect(jobsFor(draft.id, "draft.send")).toHaveLength(0);
	});
});

describe.skipIf(!testAdminUrl)(
	"the release that makes Probe Replies model-written",
	() => {
		test("autoprobe.model-text: the migration switches Auto Probe off for every User and every scheduled Draft waits for Approval", async () => {
			if (!testAdminUrl) return;
			const target = await createTestDatabase({
				adminUrl: testAdminUrl,
				prefix: "auto_probe_off",
			});
			const client = new Bun.SQL(target.url, { max: 1 });
			const before = migrationsBefore("0008_auto_probe_off_for_model_probes");
			try {
				await runMigrations(client, {
					migrationsFolder: before,
					lockKey: app.migrationLockKey,
				});
				await client`insert into profiles (user_sub, brief, auto_probe_enabled, auto_probe_enabled_at) values
				('on', 'Fit: AI labs.', true, now() - interval '1 day'),
				('off', null, false, null)`;
				const idOf = (rows: unknown) =>
					z
						.array(z.object({ id: z.string() }))
						.length(1)
						.parse(rows)[0]?.id;
				const boxId = idOf(
					await client`insert into mailboxes (user_sub, kind, address, status, imap_host, imap_port, smtp_host, smtp_port, username, sent_folder)
				values ('on', 'imap', 'alex@candidate.example', 'connected', 'imap.candidate.example', 993, 'smtp.candidate.example', 587, 'on-imap', 'Sent')
				returning id`,
				);
				const threadId = idOf(
					await client`insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email, recruiter_kind, state, origin, last_recruiter_message_at)
				values ('on', ${boxId}, 'A role', 'Tom Hale', 'tom@agency.example', 'agency', 'waiting', 'live', now())
				returning id`,
				);
				const messageId = idOf(
					await client`insert into thread_messages (thread_id, direction, rfc822_message_id, from_addr, from_name, to_addrs, subject, body_text, at)
				values (${threadId}, 'in', 'm1@agency.example', 'tom@agency.example', 'Tom Hale', 'alex@candidate.example', 'A role', 'Hi Alex', now())
				returning id`,
				);
				await client`insert into drafts (thread_id, user_sub, kind, reply_to_message_id, body_generated, state, auto_send_at)
				values (${threadId}, 'on', 'probe', ${messageId}, 'Hi Tom', 'waiting', now() + interval '1 hour')`;

				await runMigrations(client, {
					migrationsFolder: DRIZZLE,
					lockKey: app.migrationLockKey,
				});
				const profileRows = z
					.array(
						z.object({
							user_sub: z.string(),
							auto_probe_enabled: z.boolean(),
							auto_probe_enabled_at: z.date().nullable(),
							brief: z.string().nullable(),
						}),
					)
					.parse(
						await client`select user_sub, auto_probe_enabled, auto_probe_enabled_at, brief from profiles order by user_sub`,
					);
				expect(profileRows).toEqual([
					{
						user_sub: "off",
						auto_probe_enabled: false,
						auto_probe_enabled_at: null,
						brief: null,
					},
					{
						user_sub: "on",
						auto_probe_enabled: false,
						auto_probe_enabled_at: null,
						brief: "Fit: AI labs.",
					},
				]);
				const draftRows = z
					.array(
						z.object({
							state: z.string(),
							auto_send_at: z.date().nullable(),
							source: z.string().nullable(),
						}),
					)
					.parse(await client`select state, auto_send_at, source from drafts`);
				expect(draftRows).toEqual([
					{ state: "waiting", auto_send_at: null, source: null },
				]);
			} finally {
				rmSync(before, { recursive: true, force: true });
				await client.close();
				await target.drop();
			}
		}, 60_000);
	},
);
