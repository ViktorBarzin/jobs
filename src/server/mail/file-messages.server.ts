/**
 * Filing read mail (contracts/jobs.md, `mailbox.poll` and `history.scan`):
 * the steps a poll and a History Scan share.
 *
 * For each message not yet in `seen_messages`, oldest first:
 * 1. the prefilter decides obvious non-recruiter mail with no LLM call;
 * 2. a message that joins an existing Recruiter Thread skips classification;
 * 3. the rest are classified in batches of up to 20 (one LLM call each).
 *
 * Each message's outcome commits in its own transaction together with its
 * `seen_messages` row (`mailbox.read-once`): skipped, not a recruiter, or
 * stored in its Recruiter Thread with `thread.process` sent through the same
 * transaction. A crash before a commit leaves the message to be read again;
 * after the commit it is never decided again, and a concurrent run that
 * decided it first wins on the primary key. Only recruiter messages keep
 * any content (`mailbox.recruiter-only-storage`).
 *
 * An LLM error of class auth, payment or rate_limit is written to the
 * User's LLM Key and stops the run (`llm.stop-on-auth-error`); a transient
 * error or an unusable answer leaves that batch undecided and the run goes
 * on. Undecided messages stay unseen for the next run.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, eq, inArray, sql } from "drizzle-orm";

import { inboxKeys } from "#/lib/query-keys";
import {
	type Mailbox,
	type RecruiterKind,
	recruiterThreads,
	seenMessages,
	threadMessages,
} from "../db/schema.server";
import type { Tx } from "../db.server";
import { isLlmError, type LlmError } from "../externals/llm-error";
import type { Llm, RawMessage } from "../externals/types";
import { clearLlmError, noteLlmError } from "../llm-status.server";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import {
	CLASSIFY_BATCH,
	type Classification,
	classifyBatch,
} from "./classify.server";
import {
	DEFAULT_DENYLIST,
	type PrefilterOptions,
	prefilter,
	type SkipReason,
	selfDomainsFor,
} from "./prefilter.server";
import { findThread } from "./threading.server";

const log = getLogger("jobs.mail");

/** `live`: a poll. `history`: the History Scan. */
export type FileMode = "live" | "history";

/** No Draft for a recruiter message older than this (`history.drafts-recent-only`). */
export const DRAFT_WINDOW_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEY_MAX = 512;

export interface FileResult {
	/** The LLM error that stopped the run, or null. */
	stopped: LlmError | null;
	/** Read but not decided: they stay unseen and are read again next run. */
	undecided: RawMessage[];
	/** Messages decided in this run. */
	decided: number;
	/** Recruiter messages stored in a Recruiter Thread in this run. */
	stored: number;
}

export interface FileOptions {
	/** Messages per classify call; CLASSIFY_BATCH unless a test says otherwise. */
	batchSize?: number;
}

type MailboxRow = Pick<
	Mailbox,
	"id" | "userSub" | "address" | "draftsNotBefore"
>;

interface Pending {
	message: RawMessage;
	skip: SkipReason | null;
	/** Joined an existing thread when the window was built. */
	known: boolean;
	/** The model's answer; null when the call failed or left it out. */
	classification: Classification | null;
}

/** A Message-ID that fits `seen_messages.message_key` and `thread_messages.rfc822_message_id`. */
export function boundedKey(key: string): string {
	if (key.length <= KEY_MAX) return key;
	return `sha256:${new Bun.CryptoHasher("sha256").update(key).digest("hex")}`;
}

/** Rolls a message's transaction back: it stays unseen. */
class Undecided extends Error {}

async function seenKeys(
	deps: WorkerDeps,
	mailboxId: string,
	keys: string[],
): Promise<Set<string>> {
	const seen = new Set<string>();
	for (let i = 0; i < keys.length; i += 500) {
		const rows = await deps.db
			.select({ key: seenMessages.messageKey })
			.from(seenMessages)
			.where(
				and(
					eq(seenMessages.mailboxId, mailboxId),
					inArray(seenMessages.messageKey, keys.slice(i, i + 500)),
				),
			);
		for (const row of rows) seen.add(row.key);
	}
	return seen;
}

function ordered(messages: readonly RawMessage[]): RawMessage[] {
	const byKey = new Map<string, RawMessage>();
	for (const message of messages) {
		const key = boundedKey(message.key);
		if (!byKey.has(key)) byKey.set(key, { ...message, key });
	}
	return [...byKey.values()].sort(
		(a, b) =>
			a.date.getTime() - b.date.getTime() ||
			(a.imapUid ?? 0) - (b.imapUid ?? 0),
	);
}

async function createThread(
	tx: Tx,
	mailbox: MailboxRow,
	message: RawMessage,
	kind: RecruiterKind,
	mode: FileMode,
	now: Date,
): Promise<string> {
	const draftsFrom = Math.max(
		now.getTime() - DRAFT_WINDOW_DAYS * DAY_MS,
		mailbox.draftsNotBefore.getTime(),
	);
	const [thread] = await tx
		.insert(recruiterThreads)
		.values({
			userSub: mailbox.userSub,
			mailboxId: mailbox.id,
			gmailThreadId: message.gmailThreadId,
			subject: message.subject || "(no subject)",
			recruiterName: message.from.name || message.from.address,
			recruiterEmail: message.from.address.slice(0, 320),
			recruiterKind: kind,
			state: message.date.getTime() < draftsFrom ? "history" : "waiting",
			origin: mode === "history" ? "history" : "live",
			lastRecruiterMessageAt: message.date,
			extractStatus: "pending",
		})
		.returning({ id: recruiterThreads.id });
	if (!thread) throw new Error("the Recruiter Thread was not created");
	return thread.id;
}

async function store(
	deps: WorkerDeps,
	tx: Tx,
	mailbox: MailboxRow,
	threadId: string,
	message: RawMessage,
	now: Date,
): Promise<boolean> {
	const [row] = await tx
		.insert(threadMessages)
		.values({
			threadId,
			direction: "in",
			rfc822MessageId: boundedKey(message.messageId ?? message.key),
			inReplyTo: message.inReplyTo,
			references:
				message.references.length > 0
					? message.references.map((id) => `<${id}>`).join(" ")
					: null,
			fromAddr: message.from.address,
			fromName: message.from.name,
			toAddrs: message.to.map((a) => a.address).join(", "),
			subject: message.subject,
			bodyText: message.text,
			at: message.date,
		})
		.onConflictDoNothing()
		.returning({ id: threadMessages.id });
	if (!row) return false;
	await tx
		.update(recruiterThreads)
		.set({
			lastRecruiterMessageAt: sql`greatest(${recruiterThreads.lastRecruiterMessageAt}, ${message.date.toISOString()}::timestamptz)`,
			gmailThreadId: sql`coalesce(${recruiterThreads.gmailThreadId}, ${message.gmailThreadId})`,
			updatedAt: now,
		})
		.where(eq(recruiterThreads.id, threadId));
	await deps.send.send(
		"thread.process",
		{ threadId, messageId: row.id },
		{ tx },
	);
	await publishToUser(tx, mailbox.userSub, [inboxKeys.all]);
	return true;
}

/** Decides one message in its own transaction; false when it stays undecided. */
async function commit(
	deps: WorkerDeps,
	mailbox: MailboxRow,
	pending: Pending,
	mode: FileMode,
	now: Date,
): Promise<{ decided: boolean; stored: boolean }> {
	const { message } = pending;
	try {
		return await deps.db.transaction(async (tx) => {
			const [fresh] = await tx
				.insert(seenMessages)
				.values({ mailboxId: mailbox.id, messageKey: message.key })
				.onConflictDoNothing()
				.returning({ key: seenMessages.messageKey });
			// Another run decided it first.
			if (!fresh) return { decided: true, stored: false };
			if (pending.skip) return { decided: true, stored: false };
			let threadId = await findThread(tx, mailbox, message);
			if (!threadId) {
				const { classification } = pending;
				if (!classification) throw new Undecided();
				if (!classification.recruiter) return { decided: true, stored: false };
				threadId = await createThread(
					tx,
					mailbox,
					message,
					classification.kind ?? "agency",
					mode,
					now,
				);
			}
			const stored = await store(deps, tx, mailbox, threadId, message, now);
			return { decided: true, stored };
		});
	} catch (err) {
		if (err instanceof Undecided) return { decided: false, stored: false };
		throw err;
	}
}

/** Files read messages (see the module comment). */
export async function fileMessages(
	deps: WorkerDeps,
	mailbox: MailboxRow,
	llm: Llm,
	messages: readonly RawMessage[],
	mode: FileMode,
	options: FileOptions = {},
): Promise<FileResult> {
	const batchSize = Math.min(
		options.batchSize ?? CLASSIFY_BATCH,
		CLASSIFY_BATCH,
	);
	const now = deps.clock.now();
	const all = ordered(messages);
	const seen = await seenKeys(
		deps,
		mailbox.id,
		all.map((m) => m.key),
	);
	const fresh = all.filter((m) => !seen.has(m.key));
	const filter: PrefilterOptions = {
		ownAddress: mailbox.address,
		selfDomains: selfDomainsFor(mailbox.address),
		denylist: DEFAULT_DENYLIST,
	};
	const result: FileResult = {
		stopped: null,
		undecided: [],
		decided: 0,
		stored: 0,
	};
	let classified = false;

	async function flush(window: Pending[]): Promise<boolean> {
		const needs = window.filter((p) => !p.skip && !p.known);
		if (needs.length > 0) {
			try {
				const answers = await classifyBatch(
					llm,
					needs.map((p) => p.message),
				);
				needs.forEach((p, i) => {
					p.classification = answers[i] ?? null;
				});
				classified = true;
			} catch (err) {
				if (!isLlmError(err)) throw err;
				if (err.stopsRun) {
					await deps.db.transaction((tx) =>
						noteLlmError(tx, mailbox.userSub, err),
					);
					result.stopped = err;
					return false;
				}
				log.warn("classify failed; the batch waits for the next run", {
					mailbox_id: mailbox.id,
					error_class: err.class,
					error: err.message,
				});
			}
		}
		for (const pending of window) {
			const outcome = await commit(deps, mailbox, pending, mode, now);
			if (outcome.decided) result.decided += 1;
			else result.undecided.push(pending.message);
			if (outcome.stored) result.stored += 1;
		}
		return true;
	}

	let window: Pending[] = [];
	let toClassify = 0;
	for (let i = 0; i < fresh.length; i++) {
		const message = fresh[i];
		if (!message) continue;
		const skip = prefilter(message, filter);
		const known =
			skip === null && (await findThread(deps.db, mailbox, message)) !== null;
		window.push({ message, skip, known, classification: null });
		if (skip === null && !known) toClassify += 1;
		if (toClassify === batchSize) {
			if (!(await flush(window))) {
				result.undecided.push(
					...window.map((p) => p.message),
					...fresh.slice(i + 1),
				);
				return result;
			}
			window = [];
			toClassify = 0;
		}
	}
	if (window.length > 0 && !(await flush(window))) {
		result.undecided.push(...window.map((p) => p.message));
		return result;
	}
	if (classified)
		await deps.db.transaction((tx) => clearLlmError(tx, mailbox.userSub));
	return result;
}
