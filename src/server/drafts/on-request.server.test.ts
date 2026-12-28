/**
 * `thread.draft` and `requestDraftFor` (`draft.on-request`): the Draft the
 * User asks for with Draft reply or Decline, on a real Postgres with the
 * fixture LLM. It answers the last recruiter message at any age, picks its
 * kind as new mail would, always waits for Approval, and is refused while
 * a Draft is open.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";
import { and, eq } from "drizzle-orm";

import { encryptSecret } from "../crypto.server";
import {
	drafts,
	llmKeys,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import type { Llm } from "../externals/types";
import { LLM_ERRORS, scriptLlmErrors } from "../fakes/fixture-llm.server";
import { testAdminUrl } from "../fakes/test-database.server";
import { ignoreDraftFor, requestDraftFor } from "../inbox/inbox.server";
import { draftOnRequest } from "./on-request.server";
import { processThread } from "./process.server";
import {
	createWorld,
	deliver,
	NOW,
	seedUser,
	type UserOptions,
	type World,
} from "./testing.server";

let world: World;
beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createWorld("drafts_on_request");
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

async function threadOf(id: string) {
	const [thread] = await world.db
		.select()
		.from(recruiterThreads)
		.where(eq(recruiterThreads.id, id));
	if (!thread) throw new Error("no thread");
	return thread;
}

async function draftsOf(threadId: string) {
	return world.db
		.select()
		.from(drafts)
		.where(eq(drafts.threadId, threadId))
		.orderBy(drafts.createdAt);
}

async function openDraftOf(threadId: string) {
	const [open] = await world.db
		.select()
		.from(drafts)
		.where(and(eq(drafts.threadId, threadId), eq(drafts.state, "waiting")));
	if (!open) throw new Error("no waiting Draft");
	return open;
}

/** The User's reply on a thread, as `draft.send` or the legacy import stores it. */
async function storeReply(threadId: string, at: Date) {
	await world.db.insert(threadMessages).values({
		threadId,
		direction: "out",
		rfc822MessageId: `<reply-${threadId}@example.com>`,
		fromAddr: "alex.morgan@candidate.example",
		fromName: "",
		toAddrs: "recruiter@example.com",
		subject: "Re: role",
		bodyText: "What band does the role have?",
		at,
	});
}

/** A thread whose mail went through `thread.process`, with its Probe Reply sent. */
async function probedThread(sub: string, mail: string, options: UserOptions) {
	const { mailboxId } = await seedUser(world, sub, options);
	const delivered = await deliver(world, sub, mailboxId, mail);
	await processThread(world.deps, delivered);
	await world.db
		.update(drafts)
		.set({ state: "sent", sentAt: NOW })
		.where(eq(drafts.threadId, delivered.threadId));
	await storeReply(delivered.threadId, NOW);
	return delivered;
}

describe.skipIf(!testAdminUrl)("thread.draft", () => {
	test("draft.on-request, draft.probe-model-written: Draft reply on a History thread has the model write the Probe Reply from the mail and the User's template, with no extract call, waiting for Approval", async () => {
		const sub = "history-ask";
		const template =
			"Hello {recruiter_first_name}, what band, level, location, remote policy and team does {role_title} at {company} have? {user_first_name}";
		const { mailboxId } = await seedUser(world, sub, {
			probeTemplate: template,
		});
		const delivered = await deliver(world, sub, mailboxId, "history-80d");
		await processThread(world.deps, delivered);
		expect(await draftsOf(delivered.threadId)).toHaveLength(0);
		expect((await threadOf(delivered.threadId)).state).toBe("history");

		const before = world.llm.calls().length;
		const outcome = await draftOnRequest(world.deps, {
			threadId: delivered.threadId,
			kind: "reply",
		});
		expect(outcome).toMatchObject({
			kind: "done",
			draft: { kind: "probe", variant: null },
		});
		const calls = world.llm.calls().slice(before);
		expect(calls.map((c) => c.purpose)).toEqual(["probe"]);
		expect(calls[0]?.user).toContain(`<template>\n${template}\n</template>`);
		const [draft] = await draftsOf(delivered.threadId);
		expect(draft).toMatchObject({
			kind: "probe",
			source: "model",
			state: "waiting",
			autoSendAt: null,
			replyToMessageId: delivered.messageId,
		});
		expect(draft?.bodyGenerated).toStartWith("Hi Ben,");
		expect(draft?.bodyGenerated).toEndWith("Kind regards,\nAlex");
		expect((await threadOf(delivered.threadId)).state).toBe("waiting");
	});

	test("draft.on-request, autoprobe.probe-only: a Probe Reply asked for on a Fit thread with Auto Probe on is never scheduled", async () => {
		const sub = "fit-ask";
		const { mailboxId } = await seedUser(world, sub, {
			brief: "Fit: any company.",
			autoProbe: { enabledAt: new Date(NOW.getTime() - 86_400_000) },
		});
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		await world.db
			.update(recruiterThreads)
			.set({ fit: "fit", companyName: "Helix Payments" })
			.where(eq(recruiterThreads.id, delivered.threadId));
		const jobsBefore = world.jobs.length;
		const outcome = await draftOnRequest(world.deps, {
			threadId: delivered.threadId,
			kind: "reply",
		});
		expect(outcome).toMatchObject({ draft: { kind: "probe" } });
		expect((await openDraftOf(delivered.threadId)).autoSendAt).toBeNull();
		expect(world.jobs.slice(jobsBefore)).toEqual([]);
	});

	test("draft.on-request, draft.followup-order: after a sent Probe Reply, Draft reply writes the Follow-up the Follow-up order picks from the thread's stated pay", async () => {
		const partial = await probedThread("floor-package", "agency-band-gbp", {
			floorGbp: 200_000,
		});
		expect(
			await draftOnRequest(world.deps, {
				threadId: partial.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "follow_up", variant: "ask_package" } });

		const under = await probedThread("floor-under", "total-only", {
			floorGbp: 400_000,
		});
		expect(
			await draftOnRequest(world.deps, {
				threadId: under.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "follow_up", variant: "ask_flex" } });

		const over = await probedThread("floor-over", "total-only", {
			floorGbp: 200_000,
		});
		expect(
			await draftOnRequest(world.deps, {
				threadId: over.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "follow_up", variant: "call" } });

		const unstated = await probedThread("floor-none", "agency-no-band", {
			floorGbp: 200_000,
		});
		const before = world.llm.calls().length;
		expect(
			await draftOnRequest(world.deps, {
				threadId: unstated.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "follow_up", variant: "ask_band" } });
		const [call] = world.llm.calls().slice(before);
		expect(call?.purpose).toBe("follow_up");
		expect(call?.user).toContain("Variant: ask_band");
		expect(call?.user).not.toMatch(/200,?000/);
		const open = await openDraftOf(unstated.threadId);
		expect(open).toMatchObject({ state: "waiting", autoSendAt: null });
	});

	test("draft.on-request, draft.followup-order: on a migrated thread the User replied in outside Jobs, Draft reply writes the Follow-up, not a Probe Reply", async () => {
		const sub = "migrated-replied";
		const { mailboxId } = await seedUser(world, sub, { floorGbp: 200_000 });
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp", {
			daysAgo: 80,
			origin: "migrated",
		});
		await storeReply(
			delivered.threadId,
			new Date(delivered.raw.date.getTime() - 86_400_000),
		);
		await processThread(world.deps, delivered);
		expect(await draftsOf(delivered.threadId)).toHaveLength(0);

		expect(
			await draftOnRequest(world.deps, {
				threadId: delivered.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "follow_up", variant: "ask_package" } });
	});

	test("draft.on-request: Decline writes a polite decline of kind decline", async () => {
		const sub = "decline-ask";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "in-house-band-gbp");
		const before = world.llm.calls().length;
		const outcome = await draftOnRequest(world.deps, {
			threadId: delivered.threadId,
			kind: "decline",
		});
		expect(outcome).toMatchObject({
			draft: { kind: "decline", variant: "decline" },
		});
		const calls = world.llm.calls().slice(before);
		expect(calls.map((c) => c.purpose)).toEqual(["follow_up"]);
		expect(calls[0]?.user).toContain("Variant: decline");
		const draft = await openDraftOf(delivered.threadId);
		expect(draft).toMatchObject({ kind: "decline", autoSendAt: null });
		expect(draft.bodyGenerated).toContain("not a fit for me");
	});

	test("draft.on-request, fit.decline-draft: Draft reply on a Not a fit thread nothing was sent in writes a decline", async () => {
		const sub = "not-fit-ask";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "in-house-band-gbp");
		await world.db
			.update(recruiterThreads)
			.set({ fit: "not_fit" })
			.where(eq(recruiterThreads.id, delivered.threadId));
		expect(
			await draftOnRequest(world.deps, {
				threadId: delivered.threadId,
				kind: "reply",
			}),
		).toMatchObject({ draft: { kind: "decline", variant: "decline" } });
	});

	test("draft.on-request: the Draft answers the thread's last recruiter message", async () => {
		const sub = "last-ask";
		const { mailboxId } = await seedUser(world, sub);
		const first = await deliver(world, sub, mailboxId, "same-recruiter-first", {
			daysAgo: 40,
		});
		const second = await deliver(
			world,
			sub,
			mailboxId,
			"same-recruiter-second",
			{ threadId: first.threadId, daysAgo: 30 },
		);
		await draftOnRequest(world.deps, {
			threadId: first.threadId,
			kind: "reply",
		});
		expect((await openDraftOf(first.threadId)).replyToMessageId).toBe(
			second.messageId,
		);
	});

	test("draft.on-request: with a Draft open it makes nothing and calls no LLM", async () => {
		const sub = "open-ask";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		await processThread(world.deps, delivered);
		const before = world.llm.calls().length;
		for (const kind of ["reply", "decline"] as const)
			expect(
				await draftOnRequest(world.deps, {
					threadId: delivered.threadId,
					kind,
				}),
			).toEqual({ kind: "skipped", reason: "a Draft is open" });
		expect(world.llm.calls().length).toBe(before);
		expect(await draftsOf(delivered.threadId)).toHaveLength(1);
	});

	test("draft.on-request: a Draft asked for after an ignored one on the same message is made, every time", async () => {
		const sub = "again-ask";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		await processThread(world.deps, delivered);
		for (const kind of ["reply", "decline"] as const) {
			const open = await openDraftOf(delivered.threadId);
			expect(await ignoreDraftFor(world.db, sub, open.id)).toEqual({
				ok: true,
			});
			expect(
				await draftOnRequest(world.deps, {
					threadId: delivered.threadId,
					kind,
				}),
			).toMatchObject({ kind: "done" });
		}
		const all = await draftsOf(delivered.threadId);
		expect(all.map((d) => [d.kind, d.state])).toEqual([
			["probe", "ignored"],
			["probe", "ignored"],
			["decline", "waiting"],
		]);
		expect(new Set(all.map((d) => d.replyToMessageId))).toEqual(
			new Set([delivered.messageId]),
		);
		expect((await threadOf(delivered.threadId)).state).toBe("waiting");
	});

	test("draft.on-request: a Draft asked for while thread.process extracts new mail keeps the thread waiting", async () => {
		const sub = "race-ask";
		const { mailboxId } = await seedUser(world, sub);
		const first = await deliver(world, sub, mailboxId, "agency-no-band");
		await processThread(world.deps, first);
		const probe = await openDraftOf(first.threadId);
		await ignoreDraftFor(world.db, sub, probe.id);
		expect((await threadOf(first.threadId)).state).toBe("ignored");

		const second = await deliver(world, sub, mailboxId, "agency-band-gbp", {
			threadId: first.threadId,
		});
		// The User taps Draft reply while thread.process waits on its extract call.
		const llm = await world.llm.forUser(sub);
		if (!llm) throw new Error("no LLM");
		const raced: Llm = {
			backend: llm.backend,
			model: llm.model,
			complete: (req) => llm.complete(req),
			json: async (req) => {
				await draftOnRequest(world.deps, {
					threadId: first.threadId,
					kind: "reply",
				});
				return llm.json(req);
			},
		};
		const deps = {
			...world.deps,
			externals: {
				...world.deps.externals,
				llm: { ...world.llm, forUser: async () => raced },
			},
		};
		await processThread(deps, second);

		expect((await draftsOf(first.threadId)).map((d) => d.state)).toEqual([
			"ignored",
			"waiting",
		]);
		expect((await threadOf(first.threadId)).state).toBe("waiting");
	});

	test("llm.stop-on-auth-error: a 401 while writing is written to the key and makes no Draft", async () => {
		const sub = "stopped-ask";
		const { mailboxId } = await seedUser(world, sub, { admin: false });
		const secret = await encryptSecret(
			{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
			"sk-fixture",
		);
		await world.db.insert(llmKeys).values({
			userSub: sub,
			kind: "anthropic",
			model: "claude-fixture",
			secret,
			checkedAt: new Date(),
		});
		const delivered = await deliver(world, sub, mailboxId, "agency-no-band");
		scriptLlmErrors(world.stateDir, [{ ...LLM_ERRORS.auth401, sub }]);
		expect(
			await draftOnRequest(world.deps, {
				threadId: delivered.threadId,
				kind: "decline",
			}),
		).toMatchObject({ kind: "stopped" });
		expect(await draftsOf(delivered.threadId)).toHaveLength(0);
		const [key] = await world.db
			.select()
			.from(llmKeys)
			.where(eq(llmKeys.userSub, sub));
		expect(key?.lastErrorClass).toBe("auth");
		const before = world.llm.calls().length;
		expect(
			await draftOnRequest(world.deps, {
				threadId: delivered.threadId,
				kind: "decline",
			}),
		).toMatchObject({ kind: "stopped" });
		expect(world.llm.calls().length).toBe(before);
	});

	test("llm.no-key-no-mail: a User with no LLM Key gets no Draft", async () => {
		const sub = "keyless-ask";
		const { mailboxId } = await seedUser(world, sub, { admin: false });
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		expect(
			await draftOnRequest(world.deps, {
				threadId: delivered.threadId,
				kind: "reply",
			}),
		).toEqual({ kind: "skipped", reason: "no LLM Key" });
	});
});

describe.skipIf(!testAdminUrl)("requestDraftFor", () => {
	const user = (sub: string, admin = true) => ({
		sub,
		username: sub,
		admin,
	});

	test("draft.on-request: with no open Draft it sends thread.draft for the thread", async () => {
		const sub = "request-ok";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "history-80d");
		const before = world.jobs.length;
		expect(
			await requestDraftFor(
				world.db,
				user(sub),
				{ threadId: delivered.threadId, kind: "decline" },
				world.deps.send,
			),
		).toEqual({ ok: true });
		expect(world.jobs.slice(before)).toEqual([
			{
				name: "thread.draft",
				data: { threadId: delivered.threadId, kind: "decline" },
				inTx: false,
			},
		]);
	});

	test("draft.on-request: refused with draft_open while a Draft is open, and nothing is sent", async () => {
		const sub = "request-open";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		await processThread(world.deps, delivered);
		const before = world.jobs.length;
		expect(
			await requestDraftFor(
				world.db,
				user(sub),
				{ threadId: delivered.threadId, kind: "reply" },
				world.deps.send,
			),
		).toEqual({ ok: false, reason: "draft_open" });
		expect(world.jobs.length).toBe(before);
	});

	test("access.own-data-only: another User's thread is 404", async () => {
		const { mailboxId } = await seedUser(world, "request-owner");
		const delivered = await deliver(
			world,
			"request-owner",
			mailboxId,
			"agency-band-gbp",
		);
		await seedUser(world, "request-other");
		const error = await requestDraftFor(
			world.db,
			user("request-other"),
			{ threadId: delivered.threadId, kind: "reply" },
			world.deps.send,
		).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ status: 404 });
	});

	test("llm.no-key-no-mail: a User with no LLM Key is refused with no_llm_key", async () => {
		const sub = "request-keyless";
		const { mailboxId } = await seedUser(world, sub, { admin: false });
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		const error = await requestDraftFor(
			world.db,
			user(sub, false),
			{ threadId: delivered.threadId, kind: "reply" },
			world.deps.send,
		).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({ status: 409, code: "no_llm_key" });
	});

	test("llm.stop-on-auth-error: a User whose LLM run is stopped is refused with llm_stopped, and nothing is sent", async () => {
		const sub = "request-stopped";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "agency-band-gbp");
		const secret = await encryptSecret(
			{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
			"sk-fixture",
		);
		await world.db.insert(llmKeys).values({
			userSub: sub,
			kind: "anthropic",
			model: "claude-fixture",
			secret,
			checkedAt: new Date(),
			lastErrorClass: "rate_limit",
			lastError: "rate limited by the provider",
			lastErrorAt: new Date(),
		});
		const before = world.jobs.length;
		const error = await requestDraftFor(
			world.db,
			user(sub),
			{ threadId: delivered.threadId, kind: "reply" },
			world.deps.send,
		).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			status: 409,
			code: "llm_stopped",
			message: "rate limited by the provider",
		});
		expect(world.jobs.length).toBe(before);
	});
});
