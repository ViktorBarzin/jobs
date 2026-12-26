/**
 * Connected Mailboxes behind the Settings screen on a real Postgres with
 * the fixture IMAP and SMTP (quickstart Q5 mailbox parts). Zero live calls.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { decryptSecret, SecretError } from "../crypto.server";
import { mailboxes } from "../db/schema.server";
import type { ImapLogin, MailLogin } from "../externals/types";
import { readGoogleCalls } from "../fakes/fixture-google.server";
import { testAdminUrl } from "../fakes/test-database.server";
import {
	type ConnectImapInput,
	connectImapMailbox,
	disconnectMailboxFor,
	listMailboxViews,
	type MailboxContext,
	type MailboxView,
	startHistoryScanFor,
} from "./mailboxes.server";
import {
	createMailWorld,
	type MailWorld,
	seedMailbox,
	seedUser,
} from "./testing.server";

let world: MailWorld;
let logins: { imap: ImapLogin[]; smtp: MailLogin[] };
let ctx: MailboxContext;

beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createMailWorld("mail_boxes");
	logins = { imap: [], smtp: [] };
	const { externals } = world;
	ctx = {
		db: world.db,
		jobs: world.deps.send,
		externals: {
			...externals,
			imap: (login) => {
				logins.imap.push(login);
				return externals.imap(login);
			},
			smtp: (login) => {
				logins.smtp.push(login);
				return externals.smtp(login);
			},
		},
	};
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

function input(overrides: Partial<ConnectImapInput> = {}): ConnectImapInput {
	return {
		address: "Alex@Mailbox.example",
		imapHost: "imap.mailbox.example",
		imapPort: 993,
		smtpHost: "smtp.mailbox.example",
		smtpPort: 587,
		username: "alex-imap",
		password: "app-password-123",
		historyMonths: 3,
		...overrides,
	};
}

async function rowsOf(sub: string) {
	return world.db.select().from(mailboxes).where(eq(mailboxes.userSub, sub));
}

describe.skipIf(!testAdminUrl)("connectImap", () => {
	test("mailbox.imap-smtp: a wrong SMTP password says SMTP login failed and saves nothing", async () => {
		const result = await connectImapMailbox(
			ctx,
			"wrong-smtp",
			input({ password: "wrong-smtp-password" }),
		);
		expect(result).toEqual({
			ok: false,
			failed: "smtp",
			message: "SMTP login failed: 535 5.7.8 Error: authentication failed",
		});
		expect(await rowsOf("wrong-smtp")).toEqual([]);
	});

	test("mailbox.imap-smtp: a wrong IMAP password says IMAP login failed, before trying SMTP", async () => {
		const smtpBefore = logins.smtp.length;
		const result = await connectImapMailbox(
			ctx,
			"wrong-imap",
			input({ password: "wrong-imap-password" }),
		);
		expect(result).toMatchObject({ ok: false, failed: "imap" });
		expect(result.ok ? "" : result.message).toStartWith("IMAP login failed:");
		expect(logins.smtp.length).toBe(smtpBefore);
		expect(await rowsOf("wrong-imap")).toEqual([]);
	});

	test("mailbox.imap-smtp: 10.0.0.5 and localhost are refused before any connection", async () => {
		const before = { imap: logins.imap.length, smtp: logins.smtp.length };
		for (const host of ["10.0.0.5", "localhost"]) {
			const imap = await connectImapMailbox(
				ctx,
				"guarded",
				input({ imapHost: host }),
			);
			expect(imap).toMatchObject({ ok: false, failed: "host" });
			const smtp = await connectImapMailbox(
				ctx,
				"guarded",
				input({ smtpHost: host }),
			);
			expect(smtp).toMatchObject({ ok: false, failed: "host" });
		}
		expect(logins.imap.length).toBe(before.imap);
		expect(logins.smtp.length).toBe(before.smtp);
		expect(await rowsOf("guarded")).toEqual([]);
	});

	test("history.range-choice, outcome.connect-under-3min: both logins checked, the mailbox saved and the History Scan queued in the same transaction", async () => {
		const sentBefore = world.jobs.length;
		const result = await connectImapMailbox(ctx, "connector", input());
		if (!result.ok) throw new Error(result.message);
		const [row] = await rowsOf("connector");
		expect(row).toMatchObject({
			id: result.id,
			kind: "imap",
			address: "alex@mailbox.example",
			status: "connected",
			imapHost: "imap.mailbox.example",
			smtpHost: "smtp.mailbox.example",
			username: "alex-imap",
			sentFolder: "Sent",
			historyMonths: 3,
			historyState: "not_started",
		});
		// Both logins went to the guarded address with the typed name as servername.
		expect(logins.imap.at(-1)).toMatchObject({
			host: "203.0.113.10",
			servername: "imap.mailbox.example",
		});
		expect(logins.smtp.at(-1)).toMatchObject({
			host: "203.0.113.10",
			servername: "smtp.mailbox.example",
		});
		expect(world.jobs.slice(sentBefore)).toEqual([
			{ name: "history.scan", data: { mailboxId: result.id }, inTx: true },
		]);
	});

	test("history.skip: 0 months saves the mailbox with the History Scan skipped and queues nothing", async () => {
		const sentBefore = world.jobs.length;
		const result = await connectImapMailbox(
			ctx,
			"skipper",
			input({ historyMonths: 0 }),
		);
		expect(result.ok).toBe(true);
		const [row] = await rowsOf("skipper");
		expect(row).toMatchObject({ historyMonths: 0, historyState: "skipped" });
		expect(world.jobs.slice(sentBefore)).toEqual([]);
	});

	test("mailbox.encrypted-credentials: the password is not stored plain, opens only for its own row, and no view carries it", async () => {
		const first = await connectImapMailbox(ctx, "crypt", input());
		const second = await connectImapMailbox(
			ctx,
			"crypt",
			input({ address: "other@mailbox.example", password: "another-one" }),
		);
		if (!first.ok || !second.ok) throw new Error("not connected");
		const rows = await rowsOf("crypt");
		const a = rows.find((r) => r.id === first.id);
		const b = rows.find((r) => r.id === second.id);
		if (!a?.secret || !b?.secret) throw new Error("no secret");
		expect(
			Buffer.from(a.secret).includes(Buffer.from("app-password-123")),
		).toBe(false);
		const ref = (id: string) => ({
			table: "mailboxes" as const,
			column: "secret" as const,
			rowId: id,
			userSub: "crypt",
		});
		expect(await decryptSecret(ref(a.id), a.secret)).toBe("app-password-123");
		// A ciphertext copied to another row does not open there.
		await world.db
			.update(mailboxes)
			.set({ secret: a.secret })
			.where(eq(mailboxes.id, b.id));
		await expect(decryptSecret(ref(b.id), a.secret)).rejects.toBeInstanceOf(
			SecretError,
		);
		await expect(
			decryptSecret({ ...ref(a.id), userSub: "someone-else" }, a.secret),
		).rejects.toBeInstanceOf(SecretError);

		const views = await listMailboxViews(world.db, "crypt");
		expect(views).toHaveLength(2);
		for (const v of views)
			expect(Object.keys(v).sort()).toEqual([
				"address",
				"historyMonths",
				"historyState",
				"id",
				"kind",
				"lastPolledAt",
				"status",
				"statusDetail",
			]);
		// By type, too: MailboxView has no field for a secret.
		const noSecret: "secret" extends keyof MailboxView ? never : true = true;
		expect(noSecret).toBe(true);
	});

	test("a reconnect of the same address reuses the row and keeps drafts_not_before", async () => {
		const first = await connectImapMailbox(ctx, "again", input());
		if (!first.ok) throw new Error("not connected");
		const launch = new Date("2026-12-01T00:00:00Z");
		await world.db
			.update(mailboxes)
			.set({ status: "error", draftsNotBefore: launch })
			.where(eq(mailboxes.id, first.id));
		const second = await connectImapMailbox(ctx, "again", input());
		expect(second).toEqual({ ok: true, id: first.id });
		const [row] = await rowsOf("again");
		expect(row?.status).toBe("connected");
		expect(row?.draftsNotBefore.toISOString()).toBe(launch.toISOString());
	});
});

describe.skipIf(!testAdminUrl)("disconnect and History Scan", () => {
	test("mailbox.disconnect: a Gmail mailbox's token is revoked and every secret deleted", async () => {
		await seedUser(world, "leaver", { llm: "own" });
		const gmail = await seedMailbox(world, "leaver", {
			kind: "gmail",
			address: "leaver@gmail.example",
			secret: "fixture-refresh-leaver",
		});
		const imap = await seedMailbox(world, "leaver");
		expect(await disconnectMailboxFor(ctx, "leaver", gmail.id)).toEqual({
			ok: true,
		});
		await disconnectMailboxFor(ctx, "leaver", imap.id);
		const revokes = readGoogleCalls(world.stateDir).filter(
			(c) => c.type === "revoke",
		);
		expect(revokes).toContainEqual(
			expect.objectContaining({ token: "fixture-refresh-leaver" }),
		);
		for (const row of await rowsOf("leaver")) {
			expect(row.status).toBe("disconnected");
			expect(row.secret).toBeNull();
		}
	});

	test("access.own-data-only: another User's mailbox id is a 404", async () => {
		await seedUser(world, "owner", { llm: "own" });
		const box = await seedMailbox(world, "owner");
		await expect(
			disconnectMailboxFor(ctx, "intruder", box.id),
		).rejects.toMatchObject({ status: 404 });
		await expect(
			startHistoryScanFor(ctx, "intruder", { id: box.id, months: 3 }),
		).rejects.toMatchObject({ status: 404 });
		expect(await listMailboxViews(world.db, "intruder")).toEqual([]);
		const [row] = await rowsOf("owner");
		expect(row?.status).toBe("connected");
	});

	test("history.range-choice: startHistoryScan sets the range, clears the cursor and queues the scan", async () => {
		await seedUser(world, "rescan", { llm: "own" });
		const box = await seedMailbox(world, "rescan", {
			historyMonths: 0,
			historyState: "skipped",
		});
		const before = world.jobs.length;
		await startHistoryScanFor(ctx, "rescan", { id: box.id, months: 6 });
		const [row] = await rowsOf("rescan");
		expect(row).toMatchObject({
			historyMonths: 6,
			historyState: "not_started",
			historyCursor: null,
		});
		expect(world.jobs.slice(before)).toEqual([
			{ name: "history.scan", data: { mailboxId: box.id }, inTx: true },
		]);
	});
});
