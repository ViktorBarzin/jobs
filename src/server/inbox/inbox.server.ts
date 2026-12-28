/**
 * The Inbox (contracts/server-functions.md, "Inbox and Drafts"): the list of
 * Recruiter Threads, one thread with its messages and Drafts, and the three
 * things a User does with a Draft: send it (as written or edited), ignore
 * it, or undo either within a few seconds.
 *
 * Every query filters on the caller's `sub` in the same statement, also
 * when it looks a row up by id, and a row of another User answers 404
 * (data-model.md, "Per-user isolation"). Writes publish to the User inside
 * their transaction.
 *
 * Two writers move a Draft to `sending` (spec 002 data-model.md):
 * `approveDraftFor` here, the User's Approval of any kind
 * (`draft.approval-required`), and `runAutoProbe` in
 * drafts/auto-probe.server.ts, a scheduled Probe Reply
 * (`autoprobe.send-path`). The Approval is one UPDATE ... WHERE state IN
 * (waiting, failed) RETURNING, then `draft.send` inserted through the same
 * transaction, so a double tap sends once. It sets `sent_by = approval` and
 * clears `auto_send_at`, which stays set only on scheduled and auto-sent
 * rows. The send starts after a hold of `SEND_HOLD_SECONDS`, which is what
 * Undo can take back.
 */
import type { AuthUser } from "@viktorbarzin/auth";
import { ApiError } from "@viktorbarzin/runtime";
import { and, count, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";

import type { StatedPay } from "#/lib/pay";
import { inboxKeys } from "#/lib/query-keys";
import {
	companyResearch,
	type DraftKind,
	type DraftState,
	drafts,
	type ExtractStatus,
	type Fit,
	type FollowUpVariant,
	llmKeys,
	type MessageDirection,
	mailboxes,
	OPEN_DRAFT_STATES,
	profiles,
	type RecruiterKind,
	type RemotePolicy,
	type ResearchState,
	recruiterThreads,
	type ThreadState,
	threadMessages,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { type DraftCheck, draftChecks, newMessageId } from "../drafts/compose";
import { recentStop } from "../drafts/draft-rule.server";
import { type GuardInput, guardDraft } from "../drafts/guard";
import type { Payload } from "../jobs/queues.server";
import type { JobSender } from "../jobs/send.server";
import { hasLlm, subOf } from "../me.server";
import { publishToUser } from "../publish.server";

export type InboxView = "waiting" | "all";

export interface InboxDraft {
	id: string;
	kind: DraftKind;
	variant: FollowUpVariant | null;
	state: DraftState;
	body: string;
	sendError: string | null;
	/** ISO 8601: when a scheduled Auto Probe sends ("Sends at"); null when it needs Approval. */
	autoSendAt: string | null;
}

export interface InboxThread {
	id: string;
	subject: string;
	recruiterName: string;
	recruiterKind: RecruiterKind;
	companyName: string | null;
	roleTitle: string | null;
	level: string | null;
	location: string | null;
	remotePolicy: RemotePolicy | null;
	statedPay: StatedPay | null;
	state: ThreadState;
	/** Against the User's Brief; null without a Brief or when the extract failed. */
	fit: Fit | null;
	fitReason: string | null;
	/** ISO 8601. */
	lastRecruiterMessageAt: string;
	/** The open Draft: waiting, sending or failed. */
	draft: InboxDraft | null;
}

/** The last error the User's LLM Key gave (`llm.stop-on-auth-error`); null when the last call worked. */
export interface InboxLlmError {
	errorClass: string;
	message: string;
	/** ISO 8601. */
	at: string | null;
}

export type InboxPage =
	| {
			threads: InboxThread[];
			nextCursor: string | null;
			/** Drafts waiting for Approval, failed ones included. */
			waitingCount: number;
			llmError: InboxLlmError | null;
	  }
	| { blocked: "no_llm_key" };

export const INBOX_PAGE_SIZE = 50;
/** Seconds between Send and the send itself, during which Undo takes it back. */
export const SEND_HOLD_SECONDS = 10;
const APPROVABLE: DraftState[] = ["waiting", "failed"];

interface Cursor {
	at: string;
	id: string;
}

function encodeCursor(cursor: Cursor): string {
	return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(raw: string | undefined): Cursor | null {
	if (!raw) return null;
	try {
		const value = JSON.parse(
			Buffer.from(raw, "base64url").toString("utf8"),
		) as Partial<Cursor>;
		return typeof value.at === "string" && typeof value.id === "string"
			? { at: value.at, id: value.id }
			: null;
	} catch {
		return null;
	}
}

function notFound(): ApiError {
	return new ApiError(404, "not_found", "no such Draft or Recruiter Thread");
}

/** The caller's Recruiter Threads with their open Draft, newest recruiter message first. */
export async function listInboxThreads(
	db: Db | Tx,
	sub: string,
	view: InboxView,
	cursor?: string,
): Promise<{ threads: InboxThread[]; nextCursor: string | null }> {
	const after = decodeCursor(cursor);
	const rows = await db
		.select({ thread: recruiterThreads, draft: drafts })
		.from(recruiterThreads)
		.leftJoin(
			drafts,
			and(
				eq(drafts.threadId, recruiterThreads.id),
				eq(drafts.userSub, sub),
				inArray(drafts.state, OPEN_DRAFT_STATES),
			),
		)
		.where(
			and(
				eq(recruiterThreads.userSub, sub),
				view === "waiting"
					? or(
							eq(recruiterThreads.state, "waiting"),
							sql`${drafts.id} is not null`,
						)
					: undefined,
				after
					? or(
							lt(recruiterThreads.lastRecruiterMessageAt, new Date(after.at)),
							and(
								eq(recruiterThreads.lastRecruiterMessageAt, new Date(after.at)),
								lt(recruiterThreads.id, after.id),
							),
						)
					: undefined,
			),
		)
		.orderBy(
			desc(recruiterThreads.lastRecruiterMessageAt),
			desc(recruiterThreads.id),
		)
		.limit(INBOX_PAGE_SIZE + 1);
	const page = rows.slice(0, INBOX_PAGE_SIZE);
	const last = page.at(-1)?.thread;
	return {
		threads: page.map(({ thread, draft }) => ({
			id: thread.id,
			subject: thread.subject,
			recruiterName: thread.recruiterName,
			recruiterKind: thread.recruiterKind,
			companyName: thread.companyName,
			roleTitle: thread.roleTitle,
			level: thread.level,
			location: thread.location,
			remotePolicy: thread.remotePolicy,
			statedPay: thread.statedPay,
			state: thread.state,
			fit: thread.fit,
			fitReason: thread.fitReason,
			lastRecruiterMessageAt: thread.lastRecruiterMessageAt.toISOString(),
			draft: draft
				? {
						id: draft.id,
						kind: draft.kind,
						variant: draft.variant,
						state: draft.state,
						body: draft.bodySent ?? draft.bodyGenerated,
						sendError: draft.sendError,
						autoSendAt: draft.autoSendAt?.toISOString() ?? null,
					}
				: null,
		})),
		nextCursor:
			rows.length > INBOX_PAGE_SIZE && last
				? encodeCursor({
						at: last.lastRecruiterMessageAt.toISOString(),
						id: last.id,
					})
				: null,
	};
}

export async function waitingDraftCount(
	db: Db | Tx,
	sub: string,
): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(drafts)
		.where(and(eq(drafts.userSub, sub), inArray(drafts.state, APPROVABLE)));
	return row?.n ?? 0;
}

export async function llmErrorOf(
	db: Db | Tx,
	sub: string,
): Promise<InboxLlmError | null> {
	const [key] = await db
		.select({
			cls: llmKeys.lastErrorClass,
			message: llmKeys.lastError,
			at: llmKeys.lastErrorAt,
		})
		.from(llmKeys)
		.where(eq(llmKeys.userSub, sub));
	if (!key?.cls) return null;
	return {
		errorClass: key.cls,
		message: key.message ?? "",
		at: key.at?.toISOString() ?? null,
	};
}

export async function inboxPage(
	db: Db | Tx,
	sub: string,
	view: InboxView,
	cursor?: string,
): Promise<InboxPage> {
	const [list, waitingCount, llmError] = await Promise.all([
		listInboxThreads(db, sub, view, cursor),
		waitingDraftCount(db, sub),
		llmErrorOf(db, sub),
	]);
	return { ...list, waitingCount, llmError };
}

// ---------------------------------------------------------------------------
// One thread

export interface ThreadMessageView {
	id: string;
	direction: MessageDirection;
	fromName: string;
	fromAddr: string;
	/** ISO 8601. */
	at: string;
	bodyText: string;
}

export interface DraftView extends InboxDraft {
	/** ISO 8601. */
	createdAt: string;
	sentAt: string | null;
}

export interface OpenDraftView extends DraftView {
	/** The Draft checklist for `body`; Send waits until all hold. */
	checks: DraftCheck[];
	/** While `sending`: until when Undo can take the send back. ISO 8601. */
	undoUntil: string | null;
}

export interface ResearchView {
	id: string;
	state: ResearchState;
	report: string | null;
	error: string | null;
	/** ISO 8601. */
	createdAt: string;
}

export interface ThreadDetail extends Omit<InboxThread, "draft"> {
	recruiterEmail: string;
	stack: string[];
	summary: string | null;
	extractStatus: ExtractStatus;
	messages: ThreadMessageView[];
	/** Every Draft of the thread, newest first. */
	drafts: DraftView[];
	draft: OpenDraftView | null;
	research: ResearchView | null;
}

async function guardInputFor(
	db: Db | Tx,
	sub: string,
	threadId: string,
): Promise<GuardInput> {
	const [profile] = await db
		.select({ current: profiles.currentPayGbp, floor: profiles.floorGbp })
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	const incoming = await db
		.select({ body: threadMessages.bodyText })
		.from(threadMessages)
		.where(
			and(
				eq(threadMessages.threadId, threadId),
				eq(threadMessages.direction, "in"),
			),
		);
	return {
		recruiterText: incoming.map((m) => m.body).join("\n\n"),
		profile: {
			currentPayGbp: profile?.current ?? null,
			floorGbp: profile?.floor ?? null,
		},
	};
}

export async function getThreadDetail(
	db: Db | Tx,
	sub: string,
	threadId: string,
): Promise<ThreadDetail> {
	const [thread] = await db
		.select()
		.from(recruiterThreads)
		.where(
			and(eq(recruiterThreads.id, threadId), eq(recruiterThreads.userSub, sub)),
		);
	if (!thread) throw notFound();
	const [messages, history, [research]] = await Promise.all([
		db
			.select()
			.from(threadMessages)
			.where(eq(threadMessages.threadId, thread.id))
			.orderBy(threadMessages.at),
		db
			.select({
				d: drafts,
				holding: sql<boolean>`coalesce(${drafts.sendingAt} > now(), false)`,
			})
			.from(drafts)
			.where(and(eq(drafts.threadId, thread.id), eq(drafts.userSub, sub)))
			.orderBy(desc(drafts.createdAt)),
		db
			.select()
			.from(companyResearch)
			.where(
				and(
					eq(companyResearch.threadId, thread.id),
					eq(companyResearch.userSub, sub),
				),
			)
			.orderBy(desc(companyResearch.createdAt))
			.limit(1),
	]);
	const views: DraftView[] = history.map(({ d }) => ({
		id: d.id,
		kind: d.kind,
		variant: d.variant,
		state: d.state,
		body: d.bodySent ?? d.bodyGenerated,
		sendError: d.sendError,
		autoSendAt: d.autoSendAt?.toISOString() ?? null,
		createdAt: d.createdAt.toISOString(),
		sentAt: d.sentAt?.toISOString() ?? null,
	}));
	const open = history.find(({ d }) => OPEN_DRAFT_STATES.includes(d.state));
	const openRow = open?.d;
	const openView = views.find((v) => v.id === openRow?.id);
	let draft: OpenDraftView | null = null;
	if (openRow && openView) {
		const guard = guardDraft(
			openView.body,
			await guardInputFor(db, sub, thread.id),
		);
		draft = {
			...openView,
			checks: draftChecks(openView.body, openRow.kind, openRow.variant, guard),
			undoUntil:
				openRow.state === "sending" && open?.holding && openRow.sendingAt
					? openRow.sendingAt.toISOString()
					: null,
		};
	}
	return {
		id: thread.id,
		subject: thread.subject,
		recruiterName: thread.recruiterName,
		recruiterEmail: thread.recruiterEmail,
		recruiterKind: thread.recruiterKind,
		companyName: thread.companyName,
		roleTitle: thread.roleTitle,
		level: thread.level,
		location: thread.location,
		remotePolicy: thread.remotePolicy,
		stack: thread.stack,
		statedPay: thread.statedPay,
		summary: thread.summary,
		state: thread.state,
		fit: thread.fit,
		fitReason: thread.fitReason,
		extractStatus: thread.extractStatus,
		lastRecruiterMessageAt: thread.lastRecruiterMessageAt.toISOString(),
		messages: messages.map((m) => ({
			id: m.id,
			direction: m.direction,
			fromName: m.fromName,
			fromAddr: m.fromAddr,
			at: m.at.toISOString(),
			bodyText: m.bodyText,
		})),
		drafts: views,
		draft,
		research: research
			? {
					id: research.id,
					state: research.state,
					report: research.report,
					error: research.error,
					createdAt: research.createdAt.toISOString(),
				}
			: null,
	};
}

// ---------------------------------------------------------------------------
// Drafts: check, approve, ignore, undo

async function ownDraft(db: Db | Tx, sub: string, draftId: string) {
	const [row] = await db
		.select({ draft: drafts, mailboxAddress: mailboxes.address })
		.from(drafts)
		.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
		.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
		.where(
			and(
				eq(drafts.id, draftId),
				eq(drafts.userSub, sub),
				eq(recruiterThreads.userSub, sub),
			),
		);
	if (!row) throw notFound();
	return row;
}

/** The checklist for a text the User is editing; the Floor stays on the server. */
export async function checkDraftText(
	db: Db | Tx,
	sub: string,
	draftId: string,
	text: string,
): Promise<DraftCheck[]> {
	const { draft } = await ownDraft(db, sub, draftId);
	const guard = guardDraft(text, await guardInputFor(db, sub, draft.threadId));
	return draftChecks(text, draft.kind, draft.variant, guard);
}

export type ApproveResult =
	| { ok: true; undoUntil: string }
	| { ok: false; reason: "not_waiting" }
	/** The text states a number the numbers guard refuses; `matched` is the text that matched. */
	| { ok: false; reason: "numbers"; matched: string[] };

export interface ApproveOptions {
	jobs: JobSender;
	/** The tab that wrote, so it skips its own event. */
	source?: string | null;
	holdSeconds?: number;
}

export async function approveDraftFor(
	db: Db,
	sub: string,
	input: { draftId: string; body?: string },
	options: ApproveOptions,
): Promise<ApproveResult> {
	const { draft, mailboxAddress } = await ownDraft(db, sub, input.draftId);
	const body = (input.body ?? draft.bodySent ?? draft.bodyGenerated).trim();
	const guard = guardDraft(body, await guardInputFor(db, sub, draft.threadId));
	if (!guard.ok)
		return {
			ok: false,
			reason: "numbers",
			matched: [
				...guard.unknownMoney,
				...guard.nearCurrentPay,
				...guard.nearFloor,
			],
		};
	const hold = options.holdSeconds ?? SEND_HOLD_SECONDS;
	return db.transaction(async (tx) => {
		const [approved] = await tx
			.update(drafts)
			.set({
				state: "sending",
				sentBy: "approval",
				autoSendAt: null,
				approvedAt: sql`now()`,
				sendingAt: sql`now() + make_interval(secs => ${hold})`,
				bodySent: body,
				outgoingMessageId: newMessageId(mailboxAddress),
				sendError: null,
			})
			.where(
				and(
					eq(drafts.id, draft.id),
					eq(drafts.userSub, sub),
					inArray(drafts.state, APPROVABLE),
				),
			)
			.returning({ id: drafts.id, sendingAt: drafts.sendingAt });
		if (!approved?.sendingAt)
			return { ok: false, reason: "not_waiting" } as const;
		await options.jobs.send(
			"draft.send",
			{ draftId: approved.id },
			{ tx, startAfter: approved.sendingAt },
		);
		await publishToUser(
			tx,
			sub,
			[inboxKeys.all, inboxKeys.thread(draft.threadId)],
			options.source ?? null,
		);
		return { ok: true, undoUntil: approved.sendingAt.toISOString() } as const;
	});
}

export async function ignoreDraftFor(
	db: Db,
	sub: string,
	draftId: string,
	source: string | null = null,
): Promise<{ ok: true } | { ok: false; reason: "not_waiting" }> {
	const { draft } = await ownDraft(db, sub, draftId);
	return db.transaction(async (tx) => {
		const [ignored] = await tx
			.update(drafts)
			.set({ state: "ignored", autoSendAt: null })
			.where(
				and(
					eq(drafts.id, draft.id),
					eq(drafts.userSub, sub),
					inArray(drafts.state, APPROVABLE),
				),
			)
			.returning({ id: drafts.id });
		if (!ignored) return { ok: false, reason: "not_waiting" } as const;
		await tx
			.update(recruiterThreads)
			.set({ state: "ignored", updatedAt: sql`now()` })
			.where(
				and(
					eq(recruiterThreads.id, draft.threadId),
					eq(recruiterThreads.userSub, sub),
				),
			);
		await publishToUser(
			tx,
			sub,
			[inboxKeys.all, inboxKeys.thread(draft.threadId)],
			source,
		);
		return { ok: true } as const;
	});
}

/**
 * Undo after Send or Ignore: a Send still inside its hold, or an ignored
 * Draft that is the thread's latest and has no open Draft beside it, goes
 * back to `waiting`, edits kept. A send past its hold cannot come back.
 */
export async function undoDraftFor(
	db: Db,
	sub: string,
	draftId: string,
	source: string | null = null,
): Promise<{ ok: true } | { ok: false; reason: "too_late" }> {
	const { draft } = await ownDraft(db, sub, draftId);
	return db.transaction(async (tx) => {
		const [undone] = await tx
			.update(drafts)
			.set({
				state: "waiting",
				approvedAt: null,
				sendingAt: null,
				outgoingMessageId: null,
				sentBy: null,
			})
			.where(
				and(
					eq(drafts.id, draft.id),
					eq(drafts.userSub, sub),
					or(
						and(eq(drafts.state, "sending"), gt(drafts.sendingAt, sql`now()`)),
						and(
							eq(drafts.state, "ignored"),
							sql`not exists (select 1 from ${drafts} as other where other.thread_id = ${drafts.threadId} and (other.state in ('waiting', 'sending', 'failed') or other.created_at > ${drafts.createdAt}))`,
						),
					),
				),
			)
			.returning({ id: drafts.id });
		if (!undone) return { ok: false, reason: "too_late" } as const;
		await tx
			.update(recruiterThreads)
			.set({ state: "waiting", updatedAt: sql`now()` })
			.where(
				and(
					eq(recruiterThreads.id, draft.threadId),
					eq(recruiterThreads.userSub, sub),
				),
			);
		await publishToUser(
			tx,
			sub,
			[inboxKeys.all, inboxKeys.thread(draft.threadId)],
			source,
		);
		return { ok: true } as const;
	});
}

// ---------------------------------------------------------------------------
// A Draft on request

/** `reply`: the Draft new mail would get; `decline`: a polite decline. */
export type DraftRequestKind = Payload<"thread.draft">["kind"];

export type RequestDraftResult =
	| { ok: true }
	| { ok: false; reason: "draft_open" };

/**
 * Draft reply or Decline (`draft.on-request`, `inbox.thread-actions`):
 * sends `thread.draft`, keyed on the thread, so a double tap makes one
 * Draft. Refused with `draft_open` while the thread has an open Draft; 409
 * `no_llm_key` for a User with no LLM Key who is not the Admin
 * (`llm.no-key-no-mail`), since the Draft is written on it; 409
 * `llm_stopped` with the stored error while the User's LLM run is stopped
 * (`llm.stop-on-auth-error`), since the job would end without a Draft.
 */
export async function requestDraftFor(
	db: Db,
	user: Pick<AuthUser, "sub" | "username" | "admin">,
	input: { threadId: string; kind: DraftRequestKind },
	jobs: JobSender,
): Promise<RequestDraftResult> {
	const sub = subOf(user);
	const [thread] = await db
		.select({ id: recruiterThreads.id })
		.from(recruiterThreads)
		.where(
			and(
				eq(recruiterThreads.id, input.threadId),
				eq(recruiterThreads.userSub, sub),
			),
		);
	if (!thread) throw notFound();
	if (!(await hasLlm(db, user)))
		throw new ApiError(
			409,
			"no_llm_key",
			"Drafts are written on your LLM Key; add one in Settings",
		);
	const stoppedBy = await recentStop(db, sub);
	if (stoppedBy) throw new ApiError(409, "llm_stopped", stoppedBy);
	const [open] = await db
		.select({ id: drafts.id })
		.from(drafts)
		.where(
			and(
				eq(drafts.threadId, thread.id),
				inArray(drafts.state, OPEN_DRAFT_STATES),
			),
		)
		.limit(1);
	if (open) return { ok: false, reason: "draft_open" };
	await jobs.send("thread.draft", { threadId: thread.id, kind: input.kind });
	return { ok: true };
}
