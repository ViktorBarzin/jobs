/**
 * `thread.process` (contracts/jobs.md): one recruiter message of a Recruiter
 * Thread. Extracts the fields and updates the thread (`triage.extract-fields`),
 * records a Comp Point from stated pay through the CompSeam
 * (`history.comp-points-only`), and makes a Draft unless the message is
 * older than the mailbox's `drafts_not_before` or 14 days, or a Draft is
 * already open (`history.drafts-recent-only`): a Probe Reply from the
 * User's template for a thread nothing was sent in, a Follow-up Reply with
 * the variant the Follow-up order picks in code otherwise
 * (`draft.followup-order`).
 *
 * LLM calls run outside any transaction; every write, the Comp Point and
 * the realtime publish share one transaction at the end. An LLM error of
 * class auth, payment or rate_limit is written to `llm_keys.last_error*` and
 * stops the job with the thread's extract still `pending`
 * (`llm.stop-on-auth-error`). The run marks the thread `pending` before its
 * first call, so a stop, a throw or an expired job leaves it `pending`, and
 * `requeueUnprocessed` sends it again on the next `draft.reconcile`: the stop
 * lasts for the current run only.
 *
 * Fit and Auto Probe (spec 002 contracts/auto-probe.md). With a Brief, the
 * thread's first recruiter message is extracted with the Brief, and its Fit
 * and reason are stored in the transaction that first stores the extract
 * (`fit.set-once`). A Not a fit thread gets a `decline` Draft in place of the
 * Probe Reply (`fit.decline-draft`). An eligible Probe Reply, the model's
 * text and never the filled template (`autoprobe.eligible`,
 * `autoprobe.model-text`), gets `auto_send_at` and a `draft.auto-probe` job
 * through the same transaction, under the cap (`autoprobe.daily-cap`); the
 * Profile row is locked first, so scheduling, the send and the switch-off
 * see one another's writes. Follow-up Replies and declines are never
 * scheduled (`autoprobe.probe-only`). A new recruiter message clears
 * `auto_send_at` on the thread's open Draft, which then waits for Approval.
 */
import { getLogger } from "@viktorbarzin/log";
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNotNull,
	lt,
	ne,
	sql,
} from "drizzle-orm";
import { locationBucket, UNSPECIFIED_LOCATION } from "#/lib/location";
import { hasAmount, type PayRange, type StatedPay } from "#/lib/pay";
import { briefKeys, inboxKeys } from "#/lib/query-keys";
import { autoProbeSendAt } from "#/lib/send-window";
import { findOrCreateCompany } from "../companies.server";
import {
	type Draft,
	drafts,
	type Fit,
	type FollowUpVariant,
	mailboxes,
	OPEN_DRAFT_STATES,
	profiles,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { isLlmError } from "../externals/llm-error";
import { autoProbeCountOnLocalDay } from "../inbox/auto-probe-state.server";
import { clearLlmError } from "../llm-status.server";
import { placesByIds } from "../places/places.server";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import { draftChecks, firstName, type ReplyNames } from "./compose";
import {
	type DraftText,
	earlierRecruiterMessages,
	guardInputOf,
	recentStop,
	STOPPED_RUN_MS,
	stopRun,
	writeDraft,
} from "./draft-rule.server";
import type { Extracted } from "./extract";
import { extractMessage } from "./generate.server";
import { type GuardInput, guardDraft } from "./guard";
import type { FitProfile } from "./prompts.server";

const log = getLogger("jobs.drafts");

/** No Draft for a recruiter message older than this (`history.drafts-recent-only`). */
export const DRAFT_MAX_AGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A thread `pending` this long is sent to `thread.process` again: past a stopped run. */
export const REQUEUE_AFTER_MS = STOPPED_RUN_MS;
const REQUEUE_BATCH = 200;

export type ProcessOutcome =
	| { kind: "skipped"; reason: string }
	| { kind: "stopped"; error: string }
	| {
			kind: "done";
			draft: {
				id: string;
				kind: Draft["kind"];
				variant: FollowUpVariant | null;
				/** Set when the Draft was scheduled as an Auto Probe. */
				autoSendAt: Date | null;
			} | null;
			compPointId: string | null;
	  };

/** The Profile columns scheduling reads, from the row locked in its transaction. */
interface AutoProbeProfile {
	brief: string | null;
	autoProbeEnabled: boolean;
	autoProbeEnabledAt: Date | null;
	autoProbeDailyCap: number;
	timeZone: string;
}

/**
 * `autoprobe.eligible` past the Draft itself: a Fit or Maybe thread from
 * live mail, Auto Probe on (which needs a Brief), and the recruiter message
 * no older than 14 days and not before the switch-on.
 */
export function autoProbeEligible(input: {
	fit: Fit | null;
	origin: string;
	messageAt: Date;
	now: Date;
	profile: AutoProbeProfile | null;
}): boolean {
	const { profile } = input;
	if (input.fit !== "fit" && input.fit !== "maybe") return false;
	if (input.origin !== "live") return false;
	if (!profile?.autoProbeEnabled || profile.brief === null) return false;
	if (!profile.autoProbeEnabledAt) return false;
	if (input.messageAt.getTime() < profile.autoProbeEnabledAt.getTime())
		return false;
	return (
		input.messageAt.getTime() >=
		input.now.getTime() - DRAFT_MAX_AGE_DAYS * DAY_MS
	);
}

/** "Alex Morgan <alex@x>, other@y": the display name of the mailbox's own address. */
export function userFirstNameOf(
	toAddrs: string,
	mailboxAddress: string,
	body: string,
): string | null {
	const entries = toAddrs.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
	const own =
		entries.find((e) =>
			e.toLowerCase().includes(mailboxAddress.toLowerCase()),
		) ??
		entries[0] ??
		"";
	const named = /^\s*"?([^"<]+?)"?\s*</.exec(own);
	const fromTo = firstName(named?.[1] ?? null);
	if (fromTo) return fromTo;
	const greeting = /^\s*(?:hi|hello|hey|dear)\s+([\p{Lu}][\p{L}'-]+)/imu.exec(
		body,
	);
	return firstName(greeting?.[1] ?? null);
}

function isoDay(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function statedRange(range: PayRange | null): boolean {
	return range !== null && (range.min !== null || range.max !== null);
}

/**
 * The thread's pay after this message, part by part: a stated base, bonus
 * or equity replaces only that part, and the parts stated before are kept,
 * so an answer to the full-package ask that gives only the bonus and equity
 * keeps the base (`draft.followup-order`). The total is the latest
 * statement's: parts stated with no total are the later offer, so a total
 * stated before is dropped, and an answer that raises the base after the
 * flexibility ask is judged on the raise. Pay in another currency replaces
 * it all, since parts in two currencies cannot be added.
 */
function mergePay(
	previous: StatedPay | null,
	next: StatedPay | null,
): StatedPay | null {
	if (!next || !hasAmount(next)) return previous;
	if (!previous || !hasAmount(previous)) return next;
	if (
		next.currency !== null &&
		previous.currency !== null &&
		next.currency !== previous.currency
	)
		return next;
	const part = (key: "base" | "bonus" | "equity") =>
		statedRange(next[key]) ? next[key] : previous[key];
	return {
		currency: next.currency ?? previous.currency,
		base: part("base"),
		bonus: part("bonus"),
		equity: part("equity"),
		total: next.total,
		text: next.text ?? previous.text,
	};
}

export async function processThread(
	deps: WorkerDeps,
	input: { threadId: string; messageId: string },
): Promise<ProcessOutcome> {
	const { db } = deps;
	const [row] = await db
		.select({
			thread: recruiterThreads,
			message: threadMessages,
			mailbox: mailboxes,
		})
		.from(threadMessages)
		.innerJoin(
			recruiterThreads,
			eq(recruiterThreads.id, threadMessages.threadId),
		)
		.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
		.where(
			and(
				eq(threadMessages.id, input.messageId),
				eq(recruiterThreads.id, input.threadId),
			),
		);
	if (!row)
		return { kind: "skipped", reason: "no such message in that thread" };
	const { thread, message, mailbox } = row;
	if (message.direction !== "in")
		return { kind: "skipped", reason: "not a recruiter message" };
	const sub = thread.userSub;

	const llm = await deps.externals.llm.forUser(sub);
	if (!llm) return { kind: "skipped", reason: "no LLM Key" };
	if (thread.extractStatus !== "pending")
		await db.transaction(async (tx) => {
			await tx
				.update(recruiterThreads)
				.set({ extractStatus: "pending", updatedAt: new Date() })
				.where(eq(recruiterThreads.id, thread.id));
			await publishToUser(tx, sub, [inboxKeys.thread(thread.id)]);
		});
	const stoppedBy = await recentStop(db, sub);
	if (stoppedBy) return { kind: "stopped", error: stoppedBy };

	const [profile] = await db
		.select()
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	const messages = await db
		.select()
		.from(threadMessages)
		.where(eq(threadMessages.threadId, thread.id))
		.orderBy(threadMessages.at);
	// The thread is first sorted on its first recruiter message: only then,
	// and only with a Brief, is its Fit asked for (`fit.set-once`).
	const firstSort =
		thread.fit === null &&
		messages.find((m) => m.direction === "in")?.id === message.id;
	const brief = profile?.brief ?? null;
	const fitInput =
		firstSort && brief !== null
			? { brief, profile: await fitProfileOf(db, profile ?? null) }
			: undefined;

	let extracted: Extracted | null = null;
	try {
		extracted = await extractMessage(llm, message, fitInput);
	} catch (err) {
		if (isLlmError(err) && err.stopsRun)
			return stopRun(db, sub, err, "thread.process");
		if (!isLlmError(err) || err.class === "transient") throw err;
		log.warn("extract gave bad output twice", { thread_id: thread.id });
	}
	// A failed extract leaves no Fit; the Probe Reply then waits for Approval.
	const fit: { fit: Fit; reason: string | null } | null =
		fitInput && extracted?.fit
			? { fit: extracted.fit, reason: extracted.fitReason }
			: null;

	const history = await db
		.select()
		.from(drafts)
		.where(eq(drafts.threadId, thread.id))
		.orderBy(desc(drafts.createdAt));

	const pay = extracted?.pay ?? null;
	const companyName = extracted?.company ?? thread.companyName;
	const roleTitle = extracted?.roleTitle ?? thread.roleTitle;
	const names: ReplyNames = {
		recruiterFirstName: firstName(
			extracted?.recruiterName ?? thread.recruiterName,
		),
		company: companyName,
		roleTitle,
		userFirstName: userFirstNameOf(
			message.toAddrs,
			mailbox.address,
			message.bodyText,
		),
	};
	const guard = guardInputOf(messages, profile ?? null);

	// The Draft rule (contracts/jobs.md, thread.process).
	const now = deps.clock.now();
	const tooOld =
		message.at.getTime() < now.getTime() - DRAFT_MAX_AGE_DAYS * DAY_MS ||
		message.at.getTime() < mailbox.draftsNotBefore.getTime();
	const open = history.find((d) => OPEN_DRAFT_STATES.includes(d.state));
	const sentBefore = messages.some((m) => m.direction === "out");
	// The Fit stored on an earlier sort still holds: a later message on a
	// Not a fit thread gets a decline Draft too (`fit.decline-draft`).
	const threadFit = fit?.fit ?? thread.fit;
	let draft: DraftText | null = null;
	if (!tooOld && !open) {
		try {
			draft = await writeDraft(db, llm, {
				ask: "reply",
				sentBefore,
				fit: threadFit,
				names,
				guard,
				lastMessage: message,
				earlierMessages: earlierRecruiterMessages(messages, message),
				threadId: thread.id,
				// The thread's pay after this message: a reply that states no
				// number is judged on what was stated before.
				pay: mergePay(thread.statedPay, pay),
				profile: profile ?? null,
				now,
			});
		} catch (err) {
			if (isLlmError(err) && err.stopsRun)
				return stopRun(db, sub, err, "thread.process");
			throw err;
		}
	}

	return db.transaction(async (tx) => {
		// Locked first: the cap count, the send's recheck and the switch-off
		// all hold this row, so none of them sees half of another.
		const [locked] = await tx
			.select({
				brief: profiles.brief,
				autoProbeEnabled: profiles.autoProbeEnabled,
				autoProbeEnabledAt: profiles.autoProbeEnabledAt,
				autoProbeDailyCap: profiles.autoProbeDailyCap,
				timeZone: profiles.timeZone,
			})
			.from(profiles)
			.where(eq(profiles.userSub, sub))
			.for("update");

		// The recruiter wrote again: a scheduled Auto Probe waits for Approval.
		const unscheduled = await tx
			.update(drafts)
			.set({ autoSendAt: null })
			.where(
				and(
					eq(drafts.threadId, thread.id),
					eq(drafts.state, "waiting"),
					isNotNull(drafts.autoSendAt),
					ne(drafts.replyToMessageId, message.id),
				),
			)
			.returning({ id: drafts.id });
		if (unscheduled.length > 0)
			log.info("auto probe cancelled by a new recruiter message", {
				thread_id: thread.id,
			});

		let companyId = thread.companyId;
		if (extracted?.company) {
			const company = await findOrCreateCompany(tx, extracted.company);
			companyId = company?.id ?? companyId;
		}
		const location = extracted?.location ?? thread.location;
		const remotePolicy = extracted?.remotePolicy ?? thread.remotePolicy;
		const bucket = location
			? locationBucket(location, remotePolicy)
			: UNSPECIFIED_LOCATION;
		const level = extracted?.level ?? thread.level;

		let compPointId: string | null = null;
		if (pay && hasAmount(pay) && companyId !== null) {
			const recorded = await deps.comp.recordFromStatedPay(tx, {
				userSub: sub,
				companyId,
				level,
				locationBucket: bucket,
				pay,
				observedOn: isoDay(message.at),
			});
			compPointId = recorded?.compPointId ?? null;
		}

		let made: {
			id: string;
			kind: Draft["kind"];
			variant: FollowUpVariant | null;
			autoSendAt: Date | null;
		} | null = null;
		if (draft) {
			const autoSendAt =
				draft.kind === "probe"
					? await autoProbeSlot(tx, {
							sub,
							draft,
							guard,
							// Only on the first sort: a Probe Reply after an ignored one is never sent unasked.
							fit: fit?.fit ?? null,
							origin: thread.origin,
							messageAt: message.at,
							now,
							profile: locked ?? null,
						})
					: null;
			const [inserted] = await tx
				.insert(drafts)
				.values({
					threadId: thread.id,
					userSub: sub,
					kind: draft.kind,
					variant: draft.variant,
					replyToMessageId: message.id,
					bodyGenerated: draft.body,
					source: draft.source,
					state: "waiting",
					autoSendAt,
				})
				.onConflictDoNothing()
				.returning({ id: drafts.id });
			if (inserted) {
				made = {
					id: inserted.id,
					kind: draft.kind,
					variant: draft.variant,
					autoSendAt: null,
				};
				if (autoSendAt) {
					await deps.send.send(
						"draft.auto-probe",
						{ draftId: inserted.id },
						{ tx, startAfter: autoSendAt },
					);
					made.autoSendAt = autoSendAt;
					log.info("auto probe scheduled", {
						thread_id: thread.id,
						auto_send_at: autoSendAt.toISOString(),
					});
				}
			}
		}

		// Set only when this run decides it: `thread` was read before the LLM
		// calls, and thread.draft may have opened a Draft since. Before "history"
		// the thread row is locked, which waits for a thread.draft that is
		// committing (it updates this row), and open Drafts are read again.
		const toHistory =
			!made &&
			history.length === 0 &&
			tooOld &&
			!(await openDraftNow(tx, thread.id));
		const state = made
			? ("waiting" as const)
			: toHistory
				? ("history" as const)
				: null;
		await tx
			.update(recruiterThreads)
			.set({
				...(extracted
					? {
							recruiterName: extracted.recruiterName ?? thread.recruiterName,
							recruiterKind: extracted.recruiterKind,
							companyName,
							companyId,
							roleTitle,
							level,
							location,
							locationBucket: bucket,
							remotePolicy,
							stack:
								extracted.stack.length > 0 ? extracted.stack : thread.stack,
							statedPay: mergePay(thread.statedPay, pay),
							summary: extracted.summary || thread.summary,
							extractStatus: "ok" as const,
							...(fit ? { fit: fit.fit, fitReason: fit.reason } : {}),
						}
					: { extractStatus: "extract_failed" as const }),
				...(state ? { state } : {}),
				updatedAt: new Date(),
			})
			.where(eq(recruiterThreads.id, thread.id));
		if (extracted) await clearLlmError(tx, sub);
		await publishToUser(tx, sub, [
			inboxKeys.all,
			inboxKeys.thread(thread.id),
			...(made?.autoSendAt ? [briefKeys.all] : []),
		]);
		return { kind: "done" as const, draft: made, compPointId };
	});
}

/** The Profile facts the Fit reads, with the target Places by label. */
async function fitProfileOf(
	db: Db,
	profile: {
		level: string | null;
		targetPlaces: string[];
		stack: string[];
	} | null,
): Promise<FitProfile> {
	const places = await placesByIds(db, profile?.targetPlaces ?? []);
	return {
		level: profile?.level ?? null,
		targetLocations: places.map((p) => p.label),
		stack: profile?.stack ?? [],
	};
}

/**
 * When a new Probe Reply sends as an Auto Probe, or null when it waits for
 * Approval: eligible (`autoprobe.eligible`), the model's text, which passed
 * the Probe refusals (`autoprobe.model-text`; the filled template never
 * sends unasked), all three Draft checks pass, and the cap of `sendAt`'s
 * local day has room (`autoprobe.daily-cap`). Inside the transaction that
 * holds the Profile row.
 */
async function autoProbeSlot(
	tx: Tx,
	input: {
		sub: string;
		draft: DraftText;
		guard: GuardInput;
		fit: Fit | null;
		origin: string;
		messageAt: Date;
		now: Date;
		profile: AutoProbeProfile | null;
	},
): Promise<Date | null> {
	const { profile } = input;
	if (!profile || !autoProbeEligible(input)) return null;
	if (input.draft.source !== "model") return null;
	const { body } = input.draft;
	const checks = draftChecks(
		body,
		"probe",
		null,
		guardDraft(body, input.guard),
	);
	if (!checks.every((c) => c.ok)) return null;
	const sendAt = autoProbeSendAt(input.now, profile.timeZone);
	const scheduled = await autoProbeCountOnLocalDay(
		tx,
		input.sub,
		sendAt,
		profile.timeZone,
	);
	return scheduled < profile.autoProbeDailyCap ? sendAt : null;
}

/**
 * Sends `thread.process` again for each thread still `pending` after
 * REQUEUE_AFTER_MS, for its latest recruiter message: a run that stopped on
 * an LLM error, threw, or expired. `thread.process` is exclusive per
 * message, so a message already queued or running is not sent twice.
 */
export async function requeueUnprocessed(deps: WorkerDeps): Promise<number> {
	const latest = deps.db
		.selectDistinctOn([threadMessages.threadId], {
			threadId: threadMessages.threadId,
			messageId: threadMessages.id,
		})
		.from(threadMessages)
		.where(eq(threadMessages.direction, "in"))
		.orderBy(threadMessages.threadId, desc(threadMessages.at))
		.as("latest");
	const rows = await deps.db
		.select({ threadId: latest.threadId, messageId: latest.messageId })
		.from(recruiterThreads)
		.innerJoin(latest, eq(latest.threadId, recruiterThreads.id))
		.where(
			and(
				eq(recruiterThreads.extractStatus, "pending"),
				lt(
					recruiterThreads.updatedAt,
					sql`now() - make_interval(secs => ${REQUEUE_AFTER_MS / 1000})`,
				),
			),
		)
		.orderBy(asc(recruiterThreads.updatedAt))
		.limit(REQUEUE_BATCH);
	let sent = 0;
	for (const row of rows)
		if (await deps.send.send("thread.process", row)) sent += 1;
	return sent;
}

/**
 * Whether the thread has an open Draft as of now, read after locking the
 * thread row. thread.draft opens a Draft and updates this row in one
 * transaction, so the lock waits for it and the next read sees its Draft.
 */
async function openDraftNow(tx: Tx, threadId: string): Promise<boolean> {
	await tx
		.select({ id: recruiterThreads.id })
		.from(recruiterThreads)
		.where(eq(recruiterThreads.id, threadId))
		.for("update");
	const [open] = await tx
		.select({ id: drafts.id })
		.from(drafts)
		.where(
			and(
				eq(drafts.threadId, threadId),
				inArray(drafts.state, OPEN_DRAFT_STATES),
			),
		)
		.limit(1);
	return open !== undefined;
}
