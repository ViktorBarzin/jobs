/**
 * The mailboxes unit's jobs (contracts/jobs.md).
 *
 * - `mailbox.poll-all` (every 5 minutes): `mailbox.poll` for each connected
 *   mailbox of a User who has an LLM Key or is the Admin
 *   (`llm.no-key-no-mail`), and `history.scan` for each whose History Scan
 *   has not finished, so a scan stopped by a restart resumes.
 * - `mailbox.poll`: reads new mail since the stored position and files it
 *   (file-messages.server.ts). The position moves past a message only once
 *   it is decided. A refused login sets the mailbox to `error`.
 * - `history.scan`: pages through mail since `now - history_months`, newest
 *   first, filing each page and saving `history_cursor` after it.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, eq, exists, or } from "drizzle-orm";

import { mailboxKeys, meKeys } from "#/lib/query-keys";
import { SecretError } from "../crypto.server";
import {
	llmKeys,
	type Mailbox,
	mailboxes,
	memberChecks,
} from "../db/schema.server";
import type { Db } from "../db.server";
import {
	type Llm,
	MailLoginError,
	type MailPosition,
	type MailReader,
} from "../externals/types";
import type { Handlers, JobContext, MailQueue } from "../jobs/types";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import { MailboxUnusable, readerFor } from "./clients.server";
import { type FileResult, fileMessages } from "./file-messages.server";
import { HostRefused } from "./hosts.server";

const log = getLogger("jobs.mail");

/** Messages per History Scan page. */
export const HISTORY_PAGE_SIZE = 50;

export interface MailHandlerOptions {
	/** Messages per classify call (tests use small batches). */
	batchSize?: number;
	historyPageSize?: number;
}

async function loadMailbox(db: Db, id: string): Promise<Mailbox | null> {
	const [row] = await db.select().from(mailboxes).where(eq(mailboxes.id, id));
	return row ?? null;
}

async function markError(
	deps: WorkerDeps,
	mailbox: Mailbox,
	detail: string,
	historyFailed: boolean,
): Promise<void> {
	await deps.db.transaction(async (tx) => {
		await tx
			.update(mailboxes)
			.set({
				status: "error",
				statusDetail: detail.slice(0, 2000),
				...(historyFailed ? { historyState: "failed" as const } : {}),
			})
			.where(
				and(eq(mailboxes.id, mailbox.id), eq(mailboxes.status, "connected")),
			);
		await publishToUser(tx, mailbox.userSub, [mailboxKeys.all, meKeys.all]);
	});
}

/** The reader, or null when the mailbox was marked `error` (login refused, host refused). */
async function openReader(
	deps: WorkerDeps,
	mailbox: Mailbox,
	historyFailed: boolean,
): Promise<MailReader | null> {
	try {
		return await readerFor(deps.externals, mailbox);
	} catch (err) {
		if (
			err instanceof HostRefused ||
			err instanceof MailboxUnusable ||
			err instanceof SecretError
		) {
			await markError(deps, mailbox, err.message, historyFailed);
			return null;
		}
		throw err;
	}
}

/** The LLM for the mailbox's User, or null: no key and not the Admin, so no mail is read. */
function llmFor(deps: WorkerDeps, mailbox: Mailbox): Promise<Llm | null> {
	return deps.externals.llm.forUser(mailbox.userSub);
}

export function positionOf(mailbox: Mailbox): MailPosition {
	return mailbox.kind === "gmail"
		? {
				kind: "gmail",
				historyId: mailbox.gmailHistoryId,
				lastPolledAt: mailbox.lastPolledAt,
			}
		: {
				kind: "imap",
				uidValidity: mailbox.imapUidvalidity,
				lastUid: mailbox.imapLastUid,
				lastPolledAt: mailbox.lastPolledAt,
			};
}

/**
 * Where the next poll starts. With every message decided, the reader's new
 * position. With some undecided, an IMAP mailbox stops just before the
 * first of them; anything else stays where it was (seen messages are
 * skipped on the re-read).
 */
export function nextPosition(
	before: MailPosition,
	after: MailPosition,
	result: Pick<FileResult, "undecided">,
	now: Date,
): { position: MailPosition; advanced: boolean } {
	if (result.undecided.length === 0)
		return { position: { ...after, lastPolledAt: now }, advanced: true };
	if (
		before.kind === "imap" &&
		after.kind === "imap" &&
		before.uidValidity === after.uidValidity &&
		before.lastUid !== null &&
		result.undecided.every((m) => m.imapUid !== null)
	) {
		const first = Math.min(...result.undecided.map((m) => m.imapUid ?? 0));
		return {
			position: {
				...after,
				lastUid: Math.max(before.lastUid, first - 1),
				lastPolledAt: before.lastPolledAt,
			},
			advanced: false,
		};
	}
	return { position: before, advanced: false };
}

function positionColumns(position: MailPosition) {
	return position.kind === "gmail"
		? {
				gmailHistoryId: position.historyId,
				lastPolledAt: position.lastPolledAt,
			}
		: {
				imapUidvalidity: position.uidValidity,
				imapLastUid: position.lastUid,
				lastPolledAt: position.lastPolledAt,
			};
}

/** The History Scan's start: `months` calendar months before `now`. */
export function historySince(now: Date, months: number): Date {
	const since = new Date(now.getTime());
	since.setUTCMonth(since.getUTCMonth() - months);
	return since;
}

async function poll(
	deps: WorkerDeps,
	mailboxId: string,
	options: MailHandlerOptions,
): Promise<void> {
	const mailbox = await loadMailbox(deps.db, mailboxId);
	if (!mailbox || mailbox.status !== "connected") return;
	const llm = await llmFor(deps, mailbox);
	if (!llm) return;
	const reader = await openReader(deps, mailbox, false);
	if (!reader) return;
	const before = positionOf(mailbox);
	let read: Awaited<ReturnType<MailReader["readNew"]>>;
	try {
		read = await reader.readNew(before);
	} catch (err) {
		if (err instanceof MailLoginError) {
			await markError(deps, mailbox, err.message, false);
			return;
		}
		throw err;
	}
	const result = await fileMessages(deps, mailbox, llm, read.messages, "live", {
		...(options.batchSize ? { batchSize: options.batchSize } : {}),
	});
	const next = nextPosition(before, read.position, result, deps.clock.now());
	await deps.db.transaction(async (tx) => {
		await tx
			.update(mailboxes)
			.set({ ...positionColumns(next.position), statusDetail: null })
			.where(eq(mailboxes.id, mailbox.id));
		await publishToUser(tx, mailbox.userSub, [mailboxKeys.all]);
	});
	if (result.stopped || result.undecided.length > 0)
		log.info("poll left messages for the next run", {
			mailbox_id: mailbox.id,
			undecided: result.undecided.length,
			stopped: result.stopped?.class ?? null,
		});
}

async function scan(
	deps: WorkerDeps,
	mailboxId: string,
	ctx: JobContext,
	options: MailHandlerOptions,
): Promise<void> {
	const mailbox = await loadMailbox(deps.db, mailboxId);
	if (!mailbox || mailbox.status !== "connected") return;
	if (mailbox.historyMonths <= 0) return;
	if (mailbox.historyState === "done" || mailbox.historyState === "skipped")
		return;
	const llm = await llmFor(deps, mailbox);
	if (!llm) return;
	const reader = await openReader(deps, mailbox, true);
	if (!reader) return;
	if (mailbox.historyState !== "running")
		await deps.db.transaction(async (tx) => {
			await tx
				.update(mailboxes)
				.set({ historyState: "running" })
				.where(eq(mailboxes.id, mailbox.id));
			await publishToUser(tx, mailbox.userSub, [mailboxKeys.all]);
		});
	const since = historySince(deps.clock.now(), mailbox.historyMonths);
	const pageSize = options.historyPageSize ?? HISTORY_PAGE_SIZE;
	let cursor = mailbox.historyCursor;
	for (;;) {
		if (ctx.signal.aborted) return;
		let page: Awaited<ReturnType<MailReader["readHistory"]>>;
		try {
			page = await reader.readHistory(since, cursor, pageSize);
		} catch (err) {
			if (err instanceof MailLoginError) {
				await markError(deps, mailbox, err.message, true);
				return;
			}
			throw err;
		}
		const result = await fileMessages(
			deps,
			mailbox,
			llm,
			page.messages,
			"history",
			options.batchSize ? { batchSize: options.batchSize } : {},
		);
		// Stopped, or some messages undecided: the cursor stays before this
		// page, and the next mailbox.poll-all resumes the scan here.
		if (result.stopped || result.undecided.length > 0) return;
		const done = page.cursor === null;
		await deps.db.transaction(async (tx) => {
			await tx
				.update(mailboxes)
				.set({
					historyCursor: page.cursor,
					historyState: done ? "done" : "running",
				})
				.where(eq(mailboxes.id, mailbox.id));
			await publishToUser(tx, mailbox.userSub, [mailboxKeys.all]);
		});
		if (done) return;
		cursor = page.cursor;
	}
}

export function createMailHandlers(
	options: MailHandlerOptions = {},
): Handlers<MailQueue> {
	return {
		"mailbox.poll-all": async (_data, deps) => {
			const rows = await deps.db
				.select({
					id: mailboxes.id,
					historyMonths: mailboxes.historyMonths,
					historyState: mailboxes.historyState,
				})
				.from(mailboxes)
				.where(
					and(
						eq(mailboxes.status, "connected"),
						or(
							exists(
								deps.db
									.select({ sub: memberChecks.sub })
									.from(memberChecks)
									.where(
										and(
											eq(memberChecks.sub, mailboxes.userSub),
											eq(memberChecks.admin, true),
										),
									),
							),
							exists(
								deps.db
									.select({ sub: llmKeys.userSub })
									.from(llmKeys)
									.where(eq(llmKeys.userSub, mailboxes.userSub)),
							),
						),
					),
				);
			for (const row of rows) {
				await deps.send.send("mailbox.poll", { mailboxId: row.id });
				if (
					row.historyMonths > 0 &&
					(row.historyState === "not_started" || row.historyState === "running")
				)
					await deps.send.send("history.scan", { mailboxId: row.id });
			}
		},
		"mailbox.poll": (data, deps) => poll(deps, data.mailboxId, options),
		"history.scan": (data, deps, ctx) =>
			scan(deps, data.mailboxId, ctx, options),
	};
}
