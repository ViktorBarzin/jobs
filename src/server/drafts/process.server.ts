/**
 * `thread.process` (contracts/jobs.md): one recruiter message of a Recruiter
 * Thread. Extracts the fields and updates the thread (`triage.extract-fields`),
 * records a Comp Point from stated pay through the CompSeam
 * (`history.comp-points-only`), and makes a Draft unless the message is
 * older than the mailbox's `drafts_not_before` or 14 days, or a Draft is
 * already open (`history.drafts-recent-only`): a Probe Reply from the
 * User's template for a thread nothing was sent in, a Follow-up Reply with
 * a variant chosen in code otherwise (`draft.followup-by-floor`).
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
 * Probe Reply (`fit.decline-draft`). An eligible Probe Reply
 * (`autoprobe.eligible`) gets `auto_send_at` and a `draft.auto-probe` job
 * through the same transaction, under the cap (`autoprobe.daily-cap`); the
 * Profile row is locked first, so scheduling, the send and the switch-off
 * see one another's writes. Follow-up Replies and declines are never
 * scheduled (`autoprobe.probe-only`). A new recruiter message clears
 * `auto_send_at` on the thread's open Draft, which then waits for Approval.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, asc, desc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";
import { locationBucket, UNSPECIFIED_LOCATION } from "#/lib/location";
import { hasAmount, type StatedPay } from "#/lib/pay";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import { briefKeys, inboxKeys } from "#/lib/query-keys";
import { autoProbeSendAt } from "#/lib/send-window";
import { findOrCreateCompany } from "../companies.server";
import {
	type Draft,
	drafts,
	type Fit,
	type FollowUpVariant,
	llmKeys,
	mailboxes,
	profiles,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import type { Tx } from "../db.server";
import { isLlmError, type LlmError } from "../externals/llm-error";
import { toGbp } from "../fx.server";
import { autoProbeCountOnLocalDay } from "../inbox/auto-probe-state.server";
import { clearLlmError, noteLlmError } from "../llm-status.server";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import {
	chooseVariant,
	defaultProbe,
	draftChecks,
	fillProbe,
	firstName,
	namesSafeToAutoSend,
	payTop,
	type ReplyNames,
} from "./compose";
import type { Extracted } from "./extract";
import { extractMessage, writeFollowUp } from "./generate.server";
import { type GuardInput, guardDraft } from "./guard";
import type { FitProfile } from "./prompts.server";

const log = getLogger("jobs.drafts");

/** No Draft for a recruiter message older than this (`history.drafts-recent-only`). */
export const DRAFT_MAX_AGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A stop-class LLM error noted this recently ends the User's run before another call. */
const STOPPED_RUN_MS = 5 * 60 * 1000;
const STOP_CLASSES = ["auth", "payment", "rate_limit"];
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

/** The thread's pay after this message: a message that states an amount replaces what was stated before. */
function mergePay(
	previous: StatedPay | null,
	next: StatedPay | null,
): StatedPay | null {
	return hasAmount(next) ? next : previous;
}

async function recentStop(
	deps: WorkerDeps,
	sub: string,
): Promise<string | null> {
	const [key] = await deps.db
		.select({
			cls: llmKeys.lastErrorClass,
			at: llmKeys.lastErrorAt,
			message: llmKeys.lastError,
		})
		.from(llmKeys)
		.where(eq(llmKeys.userSub, sub));
	if (
		key?.cls &&
		STOP_CLASSES.includes(key.cls) &&
		key.at &&
		Date.now() - key.at.getTime() < STOPPED_RUN_MS
	)
		return key.message ?? key.cls;
	return null;
}

async function stop(
	deps: WorkerDeps,
	sub: string,
	error: LlmError,
): Promise<ProcessOutcome> {
	await deps.db.transaction(async (tx) => {
		await noteLlmError(tx, sub, error);
	});
	log.warn("thread.process stopped on an LLM error", { class: error.class });
	return { kind: "stopped", error: error.message };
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
	const stoppedBy = await recentStop(deps, sub);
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
			? { brief, profile: fitProfileOf(profile ?? null) }
			: undefined;

	let extracted: Extracted | null = null;
	try {
		extracted = await extractMessage(llm, message, fitInput);
	} catch (err) {
		if (isLlmError(err) && err.stopsRun) return stop(deps, sub, err);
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
	const guard: GuardInput = {
		recruiterText: messages
			.filter((m) => m.direction === "in")
			.map((m) => m.bodyText)
			.join("\n\n"),
		profile: {
			currentPayGbp: profile?.currentPayGbp ?? null,
			floorGbp: profile?.floorGbp ?? null,
		},
	};

	// The Draft rule (contracts/jobs.md, thread.process).
	const now = deps.clock.now();
	const tooOld =
		message.at.getTime() < now.getTime() - DRAFT_MAX_AGE_DAYS * DAY_MS ||
		message.at.getTime() < mailbox.draftsNotBefore.getTime();
	const open = history.find((d) =>
		["waiting", "sending", "failed"].includes(d.state),
	);
	const sentBefore = history.some((d) => d.state === "sent");
	// The Fit stored on an earlier sort still holds: a later message on a
	// Not a fit thread gets a decline Draft too (`fit.decline-draft`).
	const threadFit = fit?.fit ?? thread.fit;
	let draft: {
		kind: Draft["kind"];
		variant: FollowUpVariant | null;
		body: string;
	} | null = null;
	if (!tooOld && !open) {
		if (!sentBefore && threadFit === "not_fit") {
			try {
				const written = await writeFollowUp(
					llm,
					{ variant: "decline", names, lastMessage: message.bodyText },
					guard,
				);
				log.info("decline written", { source: written.source });
				draft = { kind: "decline", variant: "decline", body: written.body };
			} catch (err) {
				if (isLlmError(err) && err.stopsRun) return stop(deps, sub, err);
				throw err;
			}
		} else if (!sentBefore) {
			const own = fillProbe(
				profile?.probeTemplate ?? DEFAULT_PROBE_TEMPLATE,
				names,
			);
			draft = {
				kind: "probe",
				variant: null,
				body: guardDraft(own, guard).ok ? own : defaultProbe(names),
			};
		} else {
			const top = payTop(pay);
			const topGbp =
				top === null ? null : await toGbp(db, top, pay?.currency ?? "GBP", now);
			const variant = chooseVariant(
				topGbp,
				hasAmount(pay),
				profile?.floorGbp ?? null,
			);
			try {
				const written = await writeFollowUp(
					llm,
					{ variant, names, lastMessage: message.bodyText },
					guard,
				);
				log.info("follow-up written", { variant, source: written.source });
				draft = { kind: "follow_up", variant, body: written.body };
			} catch (err) {
				if (isLlmError(err) && err.stopsRun) return stop(deps, sub, err);
				throw err;
			}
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
							body: draft.body,
							names,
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

		const state = made
			? "waiting"
			: history.length === 0 && tooOld
				? "history"
				: thread.state;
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
				state,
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

function fitProfileOf(
	profile: {
		level: string | null;
		targetLocations: string[];
		stack: string[];
	} | null,
): FitProfile {
	return {
		level: profile?.level ?? null,
		targetLocations: profile?.targetLocations ?? [],
		stack: profile?.stack ?? [],
	};
}

/**
 * When a new Probe Reply sends as an Auto Probe, or null when it waits for
 * Approval: eligible (`autoprobe.eligible`), the filled-in names look like
 * names (`namesSafeToAutoSend`), all three Draft checks pass,
 * and the cap of `sendAt`'s local day has room (`autoprobe.daily-cap`).
 * Inside the transaction that holds the Profile row.
 */
async function autoProbeSlot(
	tx: Tx,
	input: {
		sub: string;
		body: string;
		names: ReplyNames;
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
	if (!namesSafeToAutoSend(input.names)) return null;
	const checks = draftChecks(
		input.body,
		"probe",
		null,
		guardDraft(input.body, input.guard),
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
