/**
 * `draft.send` and `draft.reconcile` (contracts/jobs.md, data-model.md
 * "drafts" state machine). `draft.send` sends only a Draft it finds in
 * `sending` whose hold for Undo has passed, with the Message-ID stored by
 * whoever moved it there, once (`retryLimit` 0): accepted is `sent`, refused
 * is `failed` with the error. A crash or an unknown answer leaves the Draft
 * in `sending`; `draft.reconcile` looks for its Message-ID in Sent after 10
 * minutes and settles it as `sent` or `failed`. Neither ever creates a
 * `sending` Draft, and reconcile never sends. Two writers move a Draft to
 * `sending` (spec 002 data-model.md): the User's Approval, `approveDraftFor`
 * in inbox/inbox.server.ts (`draft.approval-required`), and the Auto Probe,
 * `runAutoProbe` in drafts/auto-probe.server.ts (`autoprobe.send-path`),
 * which sends a scheduled Probe Reply with no hold.
 *
 * A non-Gmail IMAP mailbox gets its Sent copy from us, so the copy goes to
 * `\Sent` before the SMTP send: a mail that left before a crash is always in
 * Sent, and reconcile never marks it `failed` for a second send.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, eq, lt, sql } from "drizzle-orm";

import { inboxKeys } from "#/lib/query-keys";
import { SecretError } from "../crypto.server";
import {
	type Draft,
	drafts,
	type Mailbox,
	mailboxes,
	type RecruiterThread,
	recruiterThreads,
	type ThreadMessage,
	threadMessages,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { GoogleApiError, MailLoginError } from "../externals/types";
import { MailboxUnusable, readerFor, senderFor } from "../mail/clients.server";
import { HostRefused } from "../mail/hosts.server";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import { buildReply, referenceIds } from "./mime.server";

const log = getLogger("jobs.drafts");

/** A Draft in `sending` this long is looked for in Sent. */
export const RECONCILE_AFTER_MS = 10 * 60 * 1000;
export const NOT_CONFIRMED = "send not confirmed";
/** Added to a refusal that came after the copy was filed in Sent. */
export const FILED_NOT_SENT =
	"A copy is in your Sent folder, but this reply did not go out.";
/** Longer than any hold Approval sets (inbox.server.ts, SEND_HOLD_SECONDS). */
const MAX_HOLD_WAIT_MS = 30_000;

interface Sending {
	draft: Draft;
	thread: RecruiterThread;
	mailbox: Mailbox;
	replyTo: ThreadMessage;
}

function sendingQuery(db: Db | Tx) {
	return db
		.select({
			draft: drafts,
			thread: recruiterThreads,
			mailbox: mailboxes,
			replyTo: threadMessages,
		})
		.from(drafts)
		.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
		.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
		.innerJoin(threadMessages, eq(threadMessages.id, drafts.replyToMessageId));
}

/** Whether a thrown error means the mail certainly did not leave. */
function refusal(err: unknown): string | null {
	if (err instanceof MailboxUnusable)
		return `${err.message} Reconnect it in Settings to send.`;
	if (err instanceof HostRefused || err instanceof SecretError)
		return err.message;
	if (err instanceof MailLoginError)
		return `${err.protocol.toUpperCase()} login failed: ${err.message}`;
	if (err instanceof GoogleApiError)
		return err.code === "invalid_grant"
			? "Google access was revoked; reconnect the mailbox in Settings."
			: `Gmail refused the message: ${err.message}`;
	return null;
}

/** Inside the caller's transaction. */
async function markSent(tx: Tx, row: Sending, at: Date): Promise<boolean> {
	const { draft, thread, mailbox, replyTo } = row;
	const [updated] = await tx
		.update(drafts)
		.set({ state: "sent", sentAt: at, sendError: null })
		.where(and(eq(drafts.id, draft.id), eq(drafts.state, "sending")))
		.returning({ id: drafts.id });
	if (!updated) return false;
	const outgoing = draft.outgoingMessageId ?? "";
	await tx
		.insert(threadMessages)
		.values({
			threadId: thread.id,
			direction: "out",
			rfc822MessageId: outgoing,
			inReplyTo: replyTo.rfc822MessageId,
			references: [
				...referenceIds(replyTo.references),
				replyTo.rfc822MessageId,
			].join(" "),
			fromAddr: mailbox.address,
			fromName: "",
			toAddrs: thread.recruiterEmail,
			subject: replyTo.subject,
			bodyText: draft.bodySent ?? draft.bodyGenerated,
			at,
		})
		.onConflictDoNothing();
	await tx
		.update(recruiterThreads)
		.set({ state: "replied", updatedAt: at })
		.where(eq(recruiterThreads.id, thread.id));
	await publishToUser(tx, draft.userSub, [
		inboxKeys.all,
		inboxKeys.thread(thread.id),
	]);
	return true;
}

/** Inside the caller's transaction. */
async function markFailed(tx: Tx, draft: Draft, error: string): Promise<void> {
	const [updated] = await tx
		.update(drafts)
		.set({ state: "failed", sendError: error.slice(0, 2000) })
		.where(and(eq(drafts.id, draft.id), eq(drafts.state, "sending")))
		.returning({ id: drafts.id });
	if (updated)
		await publishToUser(tx, draft.userSub, [
			inboxKeys.all,
			inboxKeys.thread(draft.threadId),
		]);
}

export type SendOutcome = "sent" | "failed" | "skipped";

export async function sendDraft(
	deps: WorkerDeps,
	draftId: string,
): Promise<SendOutcome> {
	// A re-approval after Undo can find this job queued for the earlier hold:
	// wait out the new one before sending.
	const [pending] = await deps.db
		.select({
			waitMs: sql<number>`greatest(0, extract(epoch from (${drafts.sendingAt} - now())) * 1000)::int`,
		})
		.from(drafts)
		.where(and(eq(drafts.id, draftId), eq(drafts.state, "sending")));
	if (!pending) return "skipped";
	if (pending.waitMs > 0)
		await Bun.sleep(Math.min(pending.waitMs, MAX_HOLD_WAIT_MS));
	// The row stays locked while the mail goes out, so two runs never both send it.
	return deps.db.transaction(async (tx): Promise<SendOutcome> => {
		const [row] = await sendingQuery(tx)
			.where(
				and(
					eq(drafts.id, draftId),
					eq(drafts.state, "sending"),
					// The hold is over: from here on Undo can no longer take it back.
					sql`${drafts.sendingAt} <= now()`,
				),
			)
			.for("update", { of: drafts, skipLocked: true });
		const messageId = row?.draft.outgoingMessageId;
		if (!row || !messageId) return "skipped";
		const { draft, thread, mailbox, replyTo } = row;
		const raw = await buildReply({
			from: mailbox.address,
			to: { name: thread.recruiterName, address: thread.recruiterEmail },
			subject: replyTo.subject || thread.subject,
			text: draft.bodySent ?? draft.bodyGenerated,
			messageId,
			inReplyTo: replyTo.rfc822MessageId,
			priorReferences: replyTo.references,
			date: deps.clock.now(),
		});
		let error: string | null = null;
		let filed = false;
		try {
			const sender = await senderFor(deps.externals, mailbox);
			filed = await fileSent(deps, mailbox, raw);
			const result = await sender.send({
				raw,
				messageId,
				...(thread.gmailThreadId
					? { gmailThreadId: thread.gmailThreadId }
					: {}),
			});
			if (result.ok) {
				await markSent(tx, row, deps.clock.now());
				return "sent";
			}
			error = result.error;
		} catch (err) {
			error = refusal(err);
			// Not a refusal: the mail may have left. Rolling back leaves it in
			// `sending`, and reconcile settles it.
			if (error === null) throw err;
		}
		await markFailed(tx, draft, filed ? `${error} ${FILED_NOT_SENT}` : error);
		return "failed";
	});
}

function isGmailHost(host: string | null): boolean {
	return /(^|\.)(gmail|googlemail)\.com$/i.test(host ?? "");
}

/** Before an SMTP send, the copy goes to `\Sent`; Gmail files its own. True when filed. */
async function fileSent(
	deps: WorkerDeps,
	mailbox: Mailbox,
	raw: Uint8Array,
): Promise<boolean> {
	if (mailbox.kind !== "imap" || isGmailHost(mailbox.imapHost)) return false;
	await (await readerFor(deps.externals, mailbox)).appendSent(raw);
	return true;
}

export async function reconcileDrafts(
	deps: WorkerDeps,
): Promise<{ sent: number; failed: number; unsettled: number }> {
	// The database clock, as Approval set `sending_at` with it.
	const rows = await sendingQuery(deps.db).where(
		and(
			eq(drafts.state, "sending"),
			lt(
				drafts.sendingAt,
				sql`now() - make_interval(secs => ${RECONCILE_AFTER_MS / 1000})`,
			),
		),
	);
	const tally = { sent: 0, failed: 0, unsettled: 0 };
	for (const row of rows) {
		const messageId = row.draft.outgoingMessageId;
		try {
			const found =
				messageId !== null &&
				(await (
					await readerFor(deps.externals, row.mailbox)
				).findSentByMessageId(messageId));
			if (found) {
				await deps.db.transaction((tx) => markSent(tx, row, deps.clock.now()));
				tally.sent += 1;
			} else {
				await deps.db.transaction((tx) =>
					markFailed(tx, row.draft, NOT_CONFIRMED),
				);
				tally.failed += 1;
			}
		} catch (err) {
			// A disconnected mailbox can never confirm; a refused login may next time.
			if (err instanceof MailboxUnusable) {
				const message = `${NOT_CONFIRMED}: ${err.message}`;
				await deps.db.transaction((tx) => markFailed(tx, row.draft, message));
				tally.failed += 1;
				continue;
			}
			tally.unsettled += 1;
			log.warn("reconcile could not read Sent", {
				draft_id: row.draft.id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return tally;
}
