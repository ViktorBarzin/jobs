/**
 * Connected Mailboxes for the Settings screen (contracts/server-functions.md,
 * "Mailboxes"): list, connect by IMAP and SMTP, disconnect, start a History
 * Scan. Every query filters on the caller's `sub`; a foreign id is a 404.
 * Secrets are encrypted at rest (`mailbox.encrypted-credentials`) and no
 * return type here carries one.
 */
import { getLogger } from "@viktorbarzin/log";
import { ApiError } from "@viktorbarzin/runtime";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { mailboxKeys, meKeys } from "#/lib/query-keys";
import {
	type HistoryState,
	type Mailbox,
	type MailboxKind,
	type MailboxStatus,
	mailboxes,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import type { Externals } from "../externals/index.server";
import { MailLoginError } from "../externals/types";
import type { JobSender } from "../jobs/send.server";
import { publishToUser } from "../publish.server";
import { guard, openMailboxSecret, sealMailboxSecret } from "./clients.server";
import { HostRefused, normaliseHost } from "./hosts.server";

const log = getLogger("jobs.mailboxes");

/** 0 skips the History Scan (`history.skip`); 3 is the default (`history.range-choice`). */
export const HISTORY_MONTHS = [0, 1, 3, 6, 12] as const;
export type HistoryMonths = (typeof HISTORY_MONTHS)[number];
export const DEFAULT_HISTORY_MONTHS: HistoryMonths = 3;

export interface MailboxView {
	id: string;
	kind: MailboxKind;
	address: string;
	status: MailboxStatus;
	statusDetail: string | null;
	/** ISO 8601. */
	lastPolledAt: string | null;
	historyMonths: number;
	historyState: HistoryState;
}

export interface MailboxContext {
	db: Db;
	externals: Externals;
	jobs: JobSender;
}

const hostField = z.string().trim().min(1).max(253);
const portField = z.coerce.number().int().min(1).max(65_535);
const monthsField = z.union([
	z.literal(0),
	z.literal(1),
	z.literal(3),
	z.literal(6),
	z.literal(12),
]);

export const connectImapInput = z.object({
	address: z.email().max(320),
	imapHost: hostField,
	imapPort: portField,
	smtpHost: hostField,
	smtpPort: portField,
	username: z.string().trim().min(1).max(320),
	password: z.string().min(1).max(1000),
	historyMonths: monthsField,
});
export type ConnectImapInput = z.infer<typeof connectImapInput>;

export type ConnectImapResult =
	| { ok: true; id: string }
	| { ok: false; failed: "imap" | "smtp" | "host"; message: string };

export const disconnectInput = z.object({ id: z.uuid() });
export const startHistoryInput = z.object({
	id: z.uuid(),
	months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
});

function view(row: Mailbox): MailboxView {
	return {
		id: row.id,
		kind: row.kind,
		address: row.address,
		status: row.status,
		statusDetail: row.statusDetail,
		lastPolledAt: row.lastPolledAt?.toISOString() ?? null,
		historyMonths: row.historyMonths,
		historyState: row.historyState,
	};
}

export async function listMailboxViews(
	db: Db | Tx,
	sub: string,
): Promise<MailboxView[]> {
	const rows = await db
		.select()
		.from(mailboxes)
		.where(eq(mailboxes.userSub, sub))
		.orderBy(asc(mailboxes.createdAt), asc(mailboxes.address));
	return rows.map(view);
}

async function ownMailbox(db: Db | Tx, sub: string, id: string) {
	const [row] = await db
		.select()
		.from(mailboxes)
		.where(and(eq(mailboxes.id, id), eq(mailboxes.userSub, sub)));
	if (!row) throw new ApiError(404, "not_found", "No such mailbox");
	return row;
}

type MailboxValues = Omit<
	typeof mailboxes.$inferInsert,
	"id" | "userSub" | "address" | "createdAt" | "draftsNotBefore"
>;

/**
 * Inserts or reconnects the User's mailbox at `address` (the row is reused,
 * so its seen messages and threads stay, and `drafts_not_before` keeps its
 * value). The secret is sealed with the row id it is stored under.
 */
export async function upsertMailbox(
	tx: Tx,
	sub: string,
	address: string,
	secret: string,
	values: Omit<MailboxValues, "secret">,
): Promise<string> {
	const lookup = async () => {
		const [row] = await tx
			.select({ id: mailboxes.id })
			.from(mailboxes)
			.where(and(eq(mailboxes.userSub, sub), eq(mailboxes.address, address)));
		return row?.id ?? null;
	};
	const existing = await lookup();
	if (!existing) {
		const id = crypto.randomUUID();
		const [inserted] = await tx
			.insert(mailboxes)
			.values({
				id,
				userSub: sub,
				address,
				...values,
				secret: await sealMailboxSecret({ id, userSub: sub }, secret),
			})
			.onConflictDoNothing()
			.returning({ id: mailboxes.id });
		if (inserted) return inserted.id;
	}
	const id = existing ?? (await lookup());
	if (!id) throw new Error("the mailbox row vanished");
	await tx
		.update(mailboxes)
		.set({
			...values,
			secret: await sealMailboxSecret({ id, userSub: sub }, secret),
		})
		.where(eq(mailboxes.id, id));
	return id;
}

function historyColumns(months: number) {
	return {
		historyMonths: months,
		historyState: (months === 0 ? "skipped" : "not_started") as HistoryState,
		historyCursor: null,
	};
}

/**
 * `connectImap`: both hosts through the guard first (refused before any
 * connection), then one IMAP and one SMTP login; nothing is saved unless
 * both work (`mailbox.imap-smtp`). The History Scan is queued in the same
 * transaction unless the User skipped it.
 */
export async function connectImapMailbox(
	ctx: MailboxContext,
	sub: string,
	input: ConnectImapInput,
): Promise<ConnectImapResult> {
	const address = input.address.trim().toLowerCase();
	const imapHost = normaliseHost(input.imapHost);
	const smtpHost = normaliseHost(input.smtpHost);
	let imapTarget: Awaited<ReturnType<typeof guard>>;
	let smtpTarget: Awaited<ReturnType<typeof guard>>;
	try {
		imapTarget = await guard(ctx.externals, imapHost);
		smtpTarget = await guard(ctx.externals, smtpHost);
	} catch (err) {
		if (err instanceof HostRefused)
			return { ok: false, failed: "host", message: err.message };
		throw err;
	}
	const login = { username: input.username.trim(), password: input.password };
	let verified: Awaited<ReturnType<ReturnType<Externals["imap"]>["verify"]>>;
	try {
		verified = await ctx.externals
			.imap({ ...imapTarget, port: input.imapPort, ...login, sentFolder: null })
			.verify();
	} catch (err) {
		return {
			ok: false,
			failed: "imap",
			message: `IMAP login failed: ${messageOf(err)}`,
		};
	}
	try {
		await ctx.externals
			.smtp({ ...smtpTarget, port: input.smtpPort, ...login })
			.verify();
	} catch (err) {
		return {
			ok: false,
			failed: "smtp",
			message: `SMTP login failed: ${messageOf(err)}`,
		};
	}
	const position =
		verified.position.kind === "imap"
			? verified.position
			: { uidValidity: null, lastUid: null };
	const id = await ctx.db.transaction(async (tx) => {
		const mailboxId = await upsertMailbox(tx, sub, address, input.password, {
			kind: "imap",
			status: "connected",
			statusDetail: null,
			imapHost,
			imapPort: input.imapPort,
			smtpHost,
			smtpPort: input.smtpPort,
			username: login.username,
			googleAccountHash: null,
			gmailHistoryId: null,
			imapUidvalidity: position.uidValidity,
			imapLastUid: position.lastUid,
			sentFolder: verified.sentFolder,
			lastPolledAt: null,
			disconnectNotedAt: null,
			...historyColumns(input.historyMonths),
		});
		if (input.historyMonths > 0)
			await ctx.jobs.send("history.scan", { mailboxId }, { tx });
		await publishToUser(tx, sub, [mailboxKeys.all, meKeys.all]);
		return mailboxId;
	});
	return { ok: true, id };
}

function messageOf(err: unknown): string {
	if (err instanceof MailLoginError) return err.message;
	return err instanceof Error ? err.message : String(err);
}

/**
 * `disconnectMailbox` (`mailbox.disconnect`): a Gmail token is revoked
 * (one attempt; a failure is logged and the secret is deleted anyway), and
 * the secret is deleted. The row stays `disconnected`, so a reconnect of
 * the same address reuses it and nothing is read twice.
 */
export async function disconnectMailboxFor(
	ctx: MailboxContext,
	sub: string,
	id: string,
): Promise<{ ok: true }> {
	const row = await ownMailbox(ctx.db, sub, id);
	if (row.kind === "gmail" && row.secret) {
		try {
			await ctx.externals.google.revoke(await openMailboxSecret(row));
		} catch (err) {
			log.warn("Google revoke failed; the token is deleted anyway", {
				mailbox_id: row.id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	await ctx.db.transaction(async (tx) => {
		await tx
			.update(mailboxes)
			.set({
				status: "disconnected",
				statusDetail: null,
				secret: null,
				historyCursor: null,
				...(row.historyState === "running" || row.historyState === "not_started"
					? { historyState: "failed" as const }
					: {}),
			})
			.where(and(eq(mailboxes.id, id), eq(mailboxes.userSub, sub)));
		await publishToUser(tx, sub, [mailboxKeys.all, meKeys.all]);
	});
	return { ok: true };
}

/** `startHistoryScan`: a new range, the cursor cleared, `history.scan` queued. */
export async function startHistoryScanFor(
	ctx: MailboxContext,
	sub: string,
	input: z.infer<typeof startHistoryInput>,
): Promise<{ ok: true }> {
	const row = await ownMailbox(ctx.db, sub, input.id);
	if (row.status !== "connected")
		throw new ApiError(
			409,
			"not_connected",
			"Reconnect the mailbox before starting a History Scan",
		);
	if (row.historyState === "running") return { ok: true };
	await ctx.db.transaction(async (tx) => {
		await tx
			.update(mailboxes)
			.set(historyColumns(input.months))
			.where(and(eq(mailboxes.id, row.id), eq(mailboxes.userSub, sub)));
		await ctx.jobs.send("history.scan", { mailboxId: row.id }, { tx });
		await publishToUser(tx, sub, [mailboxKeys.all]);
	});
	return { ok: true };
}
