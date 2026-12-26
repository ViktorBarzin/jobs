/**
 * Approval and send (quickstart Q2, `draft.approval-required`,
 * `draft.approve-edit-ignore`, `draft.send-in-thread`,
 * `outcome.zero-unapproved-sends`), reconcile, Undo, and per-user isolation
 * (`access.own-data-only`), on a real Postgres with the fixture SMTP, IMAP
 * and Google fakes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ApiError } from "@viktorbarzin/runtime";
import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";

import { encryptSecret } from "../crypto.server";
import {
	drafts,
	mailboxes,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import { processThread } from "../drafts/process.server";
import {
	FILED_NOT_SENT,
	NOT_CONFIRMED,
	reconcileDrafts,
	sendDraft,
} from "../drafts/send.server";
import {
	createWorld,
	deliver,
	seedUser,
	type World,
} from "../drafts/testing.server";
import { parseRawMessage } from "../externals/parse-mail.server";
import {
	GMAIL_READONLY,
	GMAIL_SEND,
	readGoogleCalls,
	seedGoogleAccount,
} from "../fakes/fixture-google.server";
import { appendRaw, readFolder } from "../fakes/fixture-imap.server";
import { readSmtpOutbox, refuseNextSend } from "../fakes/fixture-smtp.server";
import { fixtureFiles } from "../fakes/state.server";
import { testAdminUrl } from "../fakes/test-database.server";
import { queueSettings } from "../jobs/queues.server";
import { bossSender } from "../jobs/send.server";
import type { WorkerDeps } from "../seams";
import {
	approveDraftFor,
	checkDraftText,
	getThreadDetail,
	ignoreDraftFor,
	inboxPage,
	listInboxThreads,
	undoDraftFor,
} from "./inbox.server";

let world: World;
beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createWorld("inbox_send");
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

const now = { jobs: () => world.deps.send, hold: 0 };

/** A User with a mailbox and one thread holding a waiting Probe Reply. */
async function probeFor(sub: string, mail = "agency-band-gbp", profile = {}) {
	const user = await seedUser(world, sub, profile);
	const delivered = await deliver(world, sub, user.mailboxId, mail);
	await processThread(world.deps, delivered);
	const [draft] = await world.db
		.select()
		.from(drafts)
		.where(eq(drafts.threadId, delivered.threadId));
	if (!draft) throw new Error("no draft");
	return { ...user, ...delivered, draft };
}

function approve(sub: string, draftId: string, body?: string) {
	return approveDraftFor(
		world.db,
		sub,
		{ draftId, ...(body === undefined ? {} : { body }) },
		{ jobs: now.jobs(), holdSeconds: now.hold },
	);
}

function outbox() {
	return readSmtpOutbox(world.stateDir);
}

async function stateOf(draftId: string) {
	const [row] = await world.db
		.select()
		.from(drafts)
		.where(eq(drafts.id, draftId));
	return row;
}

describe.skipIf(!testAdminUrl)("Send, edit, ignore (quickstart Q2)", () => {
	test("draft.send-in-thread, outcome.approve-in-one-tap: one Approval sends one reply in the recruiter's thread from the mailbox's own address", async () => {
		const { draft, threadId, address, username } = await probeFor("send-user");
		const before = outbox().length;
		expect(await approve("send-user", draft.id)).toMatchObject({ ok: true });
		expect(world.jobs.at(-1)).toEqual({
			name: "draft.send",
			data: { draftId: draft.id },
			inTx: true,
		});
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
		const sent = outbox().slice(before);
		expect(sent).toHaveLength(1);
		const mail = await parseRawMessage(sent[0]?.raw ?? "");
		expect(mail.from.address).toBe(address);
		expect(mail.to[0]?.address).toBe("priya.shah@northbridge-talent.example");
		expect(mail.inReplyTo).toBe("agency-band-gbp@fixtures.jobs.example");
		expect(mail.references.at(-1)).toBe(
			"agency-band-gbp@fixtures.jobs.example",
		);
		expect(mail.subject).toBe(
			"Re: Senior Platform Engineer at Helix Payments, London",
		);
		expect(mail.text.trim()).toBe(draft.bodyGenerated);
		const stored = await stateOf(draft.id);
		expect(stored).toMatchObject({
			state: "sent",
			bodySent: draft.bodyGenerated,
		});
		expect(mail.messageId).toBe(stored?.outgoingMessageId ?? "");
		const [thread] = await world.db
			.select()
			.from(recruiterThreads)
			.where(eq(recruiterThreads.id, threadId));
		expect(thread?.state).toBe("replied");
		const out = await world.db
			.select()
			.from(threadMessages)
			.where(eq(threadMessages.threadId, threadId));
		expect(out.filter((m) => m.direction === "out")).toHaveLength(1);
		// A non-Gmail IMAP mailbox gets the copy in Sent.
		const filed = await readFolder(world.stateDir, username, "Sent");
		expect(filed.map((m) => m.messageId)).toEqual([mail.messageId]);
		const detail = await getThreadDetail(world.db, "send-user", threadId);
		expect(detail.draft).toBeNull();
		expect(detail.drafts[0]?.state).toBe("sent");
	});

	test("draft.approve-edit-ignore: an edited Draft sends the edited text", async () => {
		const { draft } = await probeFor("edit-user");
		const edited =
			"Hi Priya,\n\nWhat is the band for this one, and which team is it?\n\nAlex";
		const before = outbox().length;
		expect(await approve("edit-user", draft.id, edited)).toMatchObject({
			ok: true,
		});
		await sendDraft(world.deps, draft.id);
		const [sent] = outbox().slice(before);
		expect((await parseRawMessage(sent?.raw ?? "")).text.trim()).toBe(edited);
		expect((await stateOf(draft.id))?.bodySent).toBe(edited);
	});

	test("draft.no-user-numbers, profile.floor-private: an edit that states the Floor is refused with the matched text and nothing is queued", async () => {
		const { draft } = await probeFor("guard-user", "agency-band-gbp", {
			floorGbp: 200_000,
			currentPayGbp: 150_000,
		});
		const jobs = world.jobs.length;
		expect(
			await approve("guard-user", draft.id, "I need £200k at least."),
		).toEqual({
			ok: false,
			reason: "numbers",
			matched: ["£200k", "£200k"],
		});
		expect(world.jobs.length).toBe(jobs);
		expect((await stateOf(draft.id))?.state).toBe("waiting");
		const checks = await checkDraftText(
			world.db,
			"guard-user",
			draft.id,
			"Is it near 150k?",
		);
		expect(checks.find((c) => c.id === "no_numbers")).toMatchObject({
			ok: false,
			detail: ["150k", "150k"],
		});
	});

	test("draft.approve-edit-ignore: Ignore sends nothing and the thread leaves Waiting", async () => {
		const { draft, threadId } = await probeFor("ignore-user");
		const before = outbox().length;
		expect(await ignoreDraftFor(world.db, "ignore-user", draft.id)).toEqual({
			ok: true,
		});
		expect(outbox().length).toBe(before);
		expect((await stateOf(draft.id))?.state).toBe("ignored");
		const waiting = await listInboxThreads(world.db, "ignore-user", "waiting");
		expect(waiting.threads.map((t) => t.id)).not.toContain(threadId);
		expect(await approve("ignore-user", draft.id)).toEqual({
			ok: false,
			reason: "not_waiting",
		});
	});

	test("an approved send the server refuses goes back to failed with the error, and a second Approval sends it once", async () => {
		const { draft } = await probeFor("refused-user");
		refuseNextSend(world.stateDir);
		await approve("refused-user", draft.id);
		expect(await sendDraft(world.deps, draft.id)).toBe("failed");
		expect(await stateOf(draft.id)).toMatchObject({
			state: "failed",
			sendError: `550 5.7.1 Message rejected by the fixture server ${FILED_NOT_SENT}`,
		});
		const page = await inboxPage(world.db, "refused-user", "waiting");
		if ("blocked" in page) throw new Error("blocked");
		expect(page.waitingCount).toBe(1);
		expect(page.threads[0]?.draft?.sendError).toContain("550");
		const before = outbox().length;
		expect(await approve("refused-user", draft.id)).toMatchObject({ ok: true });
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
		expect(await sendDraft(world.deps, draft.id)).toBe("skipped");
		expect(outbox().length - before).toBe(1);
	});

	test("draft.send-in-thread: a Gmail mailbox sends with users.messages.send in the Gmail thread", async () => {
		const sub = "gmail-user";
		await seedUser(world, sub);
		seedGoogleAccount(world.stateDir, {
			code: "gmail-user-code",
			sub: "google-gmail-user",
			email: "gmail.user@gmail.example",
			scopes: [GMAIL_READONLY, GMAIL_SEND],
			refreshToken: "refresh-gmail-user",
		});
		const [box] = await world.db
			.insert(mailboxes)
			.values({
				userSub: sub,
				kind: "gmail",
				address: "gmail.user@gmail.example",
				status: "connected",
			})
			.returning({ id: mailboxes.id });
		if (!box) throw new Error("no mailbox");
		const secret = await encryptSecret(
			{ table: "mailboxes", column: "secret", rowId: box.id, userSub: sub },
			"refresh-gmail-user",
		);
		await world.db
			.update(mailboxes)
			.set({ secret })
			.where(eq(mailboxes.id, box.id));
		const delivered = await deliver(world, sub, box.id, "in-house-band-gbp");
		await world.db
			.update(recruiterThreads)
			.set({ gmailThreadId: "gmail-thread-1" })
			.where(eq(recruiterThreads.id, delivered.threadId));
		await processThread(world.deps, delivered);
		const [draft] = await world.db
			.select()
			.from(drafts)
			.where(eq(drafts.threadId, delivered.threadId));
		if (!draft) throw new Error("no draft");
		await approve(sub, draft.id);
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
		const send = readGoogleCalls(world.stateDir).find((c) => c.type === "send");
		expect(send).toMatchObject({ type: "send", threadId: "gmail-thread-1" });
		const raw = send && "raw" in send ? String(send.raw) : "";
		expect(raw).toMatch(
			/^In-Reply-To: <in-house-band-gbp@fixtures\.jobs\.example>$/m,
		);
		expect(raw).toMatch(/^Subject: Re: /m);
	});
});

describe.skipIf(!testAdminUrl)(
	"draft.approval-required, outcome.zero-unapproved-sends",
	() => {
		test("draft.approval-required: a double tap from two promises queues one draft.send job and sends one message", async () => {
			const boss = new PgBoss({
				connectionString: world.url,
				schema: "pgboss",
				max: 2,
			});
			boss.on("error", () => {});
			await boss.start();
			try {
				const { policy, ...rest } = queueSettings("draft.send");
				await boss.createQueue("draft.send", { policy, ...rest });
				const jobs = bossSender(async () => boss);
				const { draft } = await probeFor("double-user");
				const results = await Promise.all(
					[1, 2].map(() =>
						approveDraftFor(
							world.db,
							"double-user",
							{ draftId: draft.id },
							{ jobs, holdSeconds: 0 },
						),
					),
				);
				expect(results.filter((r) => r.ok)).toHaveLength(1);
				expect(results.filter((r) => !r.ok)).toEqual([
					{ ok: false, reason: "not_waiting" },
				]);
				const queued = await boss.findJobs("draft.send", {
					data: { draftId: draft.id },
				});
				expect(queued).toHaveLength(1);
				const before = outbox().length;
				await Promise.all([
					sendDraft(world.deps, draft.id),
					sendDraft(world.deps, draft.id),
				]);
				expect(outbox().length - before).toBe(1);
			} finally {
				await boss.stop({ graceful: false });
			}
		});

		test("outcome.zero-unapproved-sends: no code path other than approveDraft and the Auto Probe sets a Draft to sending", () => {
			const root = join(import.meta.dir, "../..");
			const setsSending =
				/state:\s*["']sending["']|set\s+state\s*=\s*'sending'|state\s*=\s*'sending'\s*,/i;
			const hits = fixtureFiles("**/*.{ts,tsx}", root)
				.filter((file) => !file.endsWith(".test.ts"))
				.filter((file) => setsSending.test(readFileSync(file, "utf8")))
				.map((file) => relative(root, file));
			expect(hits).toEqual([
				"server/drafts/auto-probe.server.ts",
				"server/inbox/inbox.server.ts",
			]);
			const source = readFileSync(
				join(root, "server/inbox/inbox.server.ts"),
				"utf8",
			);
			const matches = source.match(new RegExp(setsSending.source, "gi")) ?? [];
			expect(matches).toHaveLength(1);
			const at = source.search(setsSending);
			const owner = source.slice(0, at).lastIndexOf("export async function ");
			expect(source.slice(owner, owner + 60)).toStartWith(
				"export async function approveDraftFor(",
			);
		});
	},
);

describe.skipIf(!testAdminUrl)("Undo and reconcile", () => {
	test("Undo inside the hold takes the send back; the queued job then sends nothing", async () => {
		const { draft } = await probeFor("undo-user");
		const edited = "Hi Priya,\n\nWhat is the band and the team?\n\nAlex";
		const approved = await approveDraftFor(
			world.db,
			"undo-user",
			{ draftId: draft.id, body: edited },
			{ jobs: world.deps.send, holdSeconds: 30 },
		);
		expect(approved.ok).toBe(true);
		const detail = await getThreadDetail(world.db, "undo-user", draft.threadId);
		expect(detail.draft?.undoUntil).not.toBeNull();
		expect(await undoDraftFor(world.db, "undo-user", draft.id)).toEqual({
			ok: true,
		});
		expect(await stateOf(draft.id)).toMatchObject({
			state: "waiting",
			bodySent: edited,
			outgoingMessageId: null,
		});
		const before = outbox().length;
		expect(await sendDraft(world.deps, draft.id)).toBe("skipped");
		expect(outbox().length).toBe(before);
	});

	test("Undo after the hold is too late", async () => {
		const { draft } = await probeFor("late-user");
		await approve("late-user", draft.id);
		expect(await undoDraftFor(world.db, "late-user", draft.id)).toEqual({
			ok: false,
			reason: "too_late",
		});
	});

	test("Undo after Ignore brings the Draft back", async () => {
		const { draft, threadId } = await probeFor("unignore-user");
		await ignoreDraftFor(world.db, "unignore-user", draft.id);
		expect(await undoDraftFor(world.db, "unignore-user", draft.id)).toEqual({
			ok: true,
		});
		const [thread] = await world.db
			.select()
			.from(recruiterThreads)
			.where(eq(recruiterThreads.id, threadId));
		expect(thread?.state).toBe("waiting");
		expect((await stateOf(draft.id))?.state).toBe("waiting");
	});

	test("draft.send-in-thread: reconcile finds a stuck send in Sent and marks it sent, else failed, and never sends", async () => {
		const found = await probeFor("stuck-found");
		const lost = await probeFor("stuck-lost");
		for (const sub of ["stuck-found", "stuck-lost"]) {
			const d = sub === "stuck-found" ? found.draft : lost.draft;
			await approve(sub, d.id);
		}
		await world.db
			.update(drafts)
			.set({ sendingAt: sql`now() - interval '11 minutes'` })
			.where(sql`${drafts.id} in (${found.draft.id}, ${lost.draft.id})`);
		const stuck = await stateOf(found.draft.id);
		appendRaw(
			world.stateDir,
			found.username,
			"Sent",
			`Message-ID: <${stuck?.outgoingMessageId}>\r\nSubject: Re: x\r\n\r\nHi\r\n`,
		);
		const before = outbox().length;
		const tally = await reconcileDrafts(world.deps);
		expect(tally).toMatchObject({ sent: 1, failed: 1 });
		expect(outbox().length).toBe(before);
		expect((await stateOf(found.draft.id))?.state).toBe("sent");
		expect(await stateOf(lost.draft.id)).toMatchObject({
			state: "failed",
			sendError: NOT_CONFIRMED,
		});
	});
});

describe.skipIf(!testAdminUrl)("A crash after the send", () => {
	test("draft.send-in-thread: an IMAP mailbox's mail that left before the commit is in Sent, so reconcile marks it sent and it is never sent twice", async () => {
		const { draft, username } = await probeFor("crash-user");
		await approve("crash-user", draft.id);
		const { externals } = world.deps;
		const crashing: WorkerDeps = {
			...world.deps,
			externals: {
				...externals,
				smtp: (login) => {
					const real = externals.smtp(login);
					return {
						...real,
						async send(mail) {
							await real.send(mail);
							throw new Error("worker killed before COMMIT");
						},
					};
				},
			},
		};
		const before = outbox().length;
		await expect(sendDraft(crashing, draft.id)).rejects.toThrow(
			"worker killed",
		);
		expect((await stateOf(draft.id))?.state).toBe("sending");
		await world.db
			.update(drafts)
			.set({ sendingAt: sql`now() - interval '11 minutes'` })
			.where(eq(drafts.id, draft.id));
		await reconcileDrafts(world.deps);
		const stored = await stateOf(draft.id);
		expect(stored?.state).toBe("sent");
		expect(outbox().length - before).toBe(1);
		const filed = await readFolder(world.stateDir, username, "Sent");
		expect(filed.map((m) => m.messageId)).toContain(
			stored?.outgoingMessageId ?? "",
		);
		expect(await approve("crash-user", draft.id)).toEqual({
			ok: false,
			reason: "not_waiting",
		});
	});
});

describe.skipIf(!testAdminUrl)("access.own-data-only", () => {
	test("access.own-data-only: another User's thread and Draft ids answer 404 in every function", async () => {
		const { draft, threadId } = await probeFor("owner-a");
		await seedUser(world, "intruder-b");
		const calls: [string, () => Promise<unknown>][] = [
			["getThread", () => getThreadDetail(world.db, "intruder-b", threadId)],
			["approveDraft", () => approve("intruder-b", draft.id)],
			["ignoreDraft", () => ignoreDraftFor(world.db, "intruder-b", draft.id)],
			["undoDraft", () => undoDraftFor(world.db, "intruder-b", draft.id)],
			[
				"checkDraft",
				() => checkDraftText(world.db, "intruder-b", draft.id, "x"),
			],
		];
		for (const [name, call] of calls) {
			const error = await call().then(
				() => null,
				(err: unknown) => err,
			);
			expect({
				name,
				status: error instanceof ApiError ? error.status : null,
			}).toEqual({ name, status: 404 });
		}
		expect((await stateOf(draft.id))?.state).toBe("waiting");
		const page = await listInboxThreads(world.db, "intruder-b", "all");
		expect(page.threads.map((t) => t.id)).not.toContain(threadId);
	});

	test("profile.floor-private: the thread view carries no Floor or current pay", async () => {
		const { threadId } = await probeFor("private-user", "agency-band-gbp", {
			floorGbp: 212_345,
			currentPayGbp: 161_234,
		});
		const json = JSON.stringify(
			await getThreadDetail(world.db, "private-user", threadId),
		);
		for (const leak of [
			"212345",
			"212,345",
			"212k",
			"161234",
			"161,234",
			"161k",
			"floorGbp",
			"currentPay",
		])
			expect(json).not.toContain(leak);
	});
});
