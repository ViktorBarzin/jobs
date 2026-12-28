/**
 * Auto Probe at send time (spec 002 contracts/auto-probe.md, queue
 * `draft.auto-probe`, `autoprobe.recheck`, `autoprobe.send-path`).
 *
 * `runAutoProbe` locks the Draft and the User's Profile (FOR UPDATE) and
 * goes on only if kind is `probe`, the text is the model's
 * (`autoprobe.model-text`), state is `waiting`, `auto_send_at <= now`
 * (from `deps.clock`, never SQL now(), so the fake clock drives it), now is
 * inside the send window (a job that runs late does not send at night), Auto
 * Probe is on, the three Draft checks pass, the cap holds and no recruiter
 * message is newer than `reply_to_message_id`. Then, in one transaction, it
 * moves the Draft to `sending` with `sent_by = auto_probe` and sends the
 * unchanged `draft.send`, as an Approval would. On a failed check it clears
 * `auto_send_at`, so the Draft waits for Approval.
 *
 * `recoverLostAutoProbes` runs it again from `draft.reconcile` for a Draft
 * whose job was lost: still `waiting` with `auto_send_at` past by more than
 * the job's expiry (`retryLimit` 0, so a failed run or a dead worker leaves
 * no retry).
 *
 * This is one of the two writers of `sending`; the other is the Approval,
 * `approveDraftFor` in inbox/inbox.server.ts. `sending-writers.test.ts`
 * fails on a third.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, count, eq, gt, gte, isNotNull, lt, ne, sql } from "drizzle-orm";

import { briefKeys, inboxKeys } from "#/lib/query-keys";
import {
	AUTO_PROBE_DELAY_MS,
	autoProbeSendAt,
	localDay,
	localDayBounds,
} from "#/lib/send-window";
import {
	drafts,
	mailboxes,
	profiles,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import type { Tx } from "../db.server";
import { QUEUES } from "../jobs/queues.server";
import type { AutoProbeQueue, Handlers } from "../jobs/types";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import { draftChecks, newMessageId } from "./compose";
import { type GuardInput, guardDraft } from "./guard";

const log = getLogger("jobs.drafts");

/** Why a due Auto Probe did not send; every reason but `not_found` leaves the Draft waiting. */
export type AutoProbeSkip =
	| "not_found"
	| "not_probe"
	| "not_model_text"
	| "not_waiting"
	| "not_scheduled"
	| "not_due"
	| "outside_window"
	| "auto_probe_off"
	| "checks_failed"
	| "cap_reached"
	| "recruiter_wrote";

export type AutoProbeOutcome =
	| { sent: true }
	| { sent: false; reason: AutoProbeSkip };

/** The numbers guard's input for a thread: every recruiter message, and the private figures. */
async function guardInputOf(
	tx: Tx,
	threadId: string,
	profile: { currentPayGbp: number | null; floorGbp: number | null },
): Promise<GuardInput> {
	const incoming = await tx
		.select({ body: threadMessages.bodyText })
		.from(threadMessages)
		.where(
			and(
				eq(threadMessages.threadId, threadId),
				eq(threadMessages.direction, "in"),
			),
		)
		.orderBy(threadMessages.at);
	return {
		recruiterText: incoming.map((m) => m.body).join("\n\n"),
		profile,
	};
}

/**
 * Auto Probes already handed to `draft.send` on the local day of `at`,
 * this Draft excluded. Scheduled ones do not count here: the cap is held by
 * what leaves, so a cap lowered after scheduling still holds.
 */
async function sentOnLocalDay(
	tx: Tx,
	sub: string,
	draftId: string,
	at: Date,
	tz: string,
): Promise<number> {
	const { start, end } = localDayBounds(localDay(at, tz), tz);
	const [row] = await tx
		.select({ n: count() })
		.from(drafts)
		.where(
			and(
				eq(drafts.userSub, sub),
				eq(drafts.sentBy, "auto_probe"),
				ne(drafts.id, draftId),
				gte(drafts.autoSendAt, start),
				lt(drafts.autoSendAt, end),
			),
		);
	return row?.n ?? 0;
}

/**
 * Whether `t` is inside the send window, Monday to Friday 08:00 to 19:00 in
 * `tz`: only then does a thread sorted one delay earlier send at `t` itself.
 */
function inSendWindow(t: Date, tz: string): boolean {
	return (
		autoProbeSendAt(
			new Date(t.getTime() - AUTO_PROBE_DELAY_MS),
			tz,
		).getTime() === t.getTime()
	);
}

export async function runAutoProbe(
	deps: Pick<WorkerDeps, "db" | "send" | "clock">,
	draftId: string,
): Promise<AutoProbeOutcome> {
	const now = deps.clock.now();
	return deps.db.transaction(async (tx): Promise<AutoProbeOutcome> => {
		const [owner] = await tx
			.select({ sub: drafts.userSub })
			.from(drafts)
			.where(eq(drafts.id, draftId));
		if (!owner) return { sent: false, reason: "not_found" };
		// The lock order of thread.process and the switch-off: the Profile,
		// then the Draft. The Profile lock also makes the cap count exact.
		const [profile] = await tx
			.select({
				brief: profiles.brief,
				enabled: profiles.autoProbeEnabled,
				cap: profiles.autoProbeDailyCap,
				timeZone: profiles.timeZone,
				currentPayGbp: profiles.currentPayGbp,
				floorGbp: profiles.floorGbp,
			})
			.from(profiles)
			.where(eq(profiles.userSub, owner.sub))
			.for("update");
		const [row] = await tx
			.select({
				draft: drafts,
				mailboxAddress: mailboxes.address,
			})
			.from(drafts)
			.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
			.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
			.where(
				and(
					eq(drafts.id, draftId),
					eq(recruiterThreads.userSub, drafts.userSub),
				),
			)
			.for("update", { of: drafts });
		if (!row) return { sent: false, reason: "not_found" };
		const { draft } = row;
		const sub = draft.userSub;

		const skip = async (reason: AutoProbeSkip): Promise<AutoProbeOutcome> => {
			// A Draft that left or never was scheduled keeps its row as it is:
			// `auto_send_at` stays on an Auto Probe already sent.
			if (draft.state === "waiting" && draft.autoSendAt !== null) {
				await tx
					.update(drafts)
					.set({ autoSendAt: null })
					.where(and(eq(drafts.id, draft.id), eq(drafts.state, "waiting")));
				await publishToUser(tx, sub, [
					inboxKeys.all,
					inboxKeys.thread(draft.threadId),
					briefKeys.all,
				]);
			}
			log.info("auto probe held for Approval", { draft_id: draft.id, reason });
			return { sent: false, reason };
		};

		if (draft.state !== "waiting") return skip("not_waiting");
		if (draft.autoSendAt === null) return skip("not_scheduled");
		if (draft.kind !== "probe") return skip("not_probe");
		if (draft.source !== "model") return skip("not_model_text");
		if (draft.autoSendAt.getTime() > now.getTime()) return skip("not_due");
		if (!profile?.enabled || profile.brief === null)
			return skip("auto_probe_off");
		if (!inSendWindow(now, profile.timeZone)) return skip("outside_window");

		const body = draft.bodyGenerated;
		const guard = guardDraft(
			body,
			await guardInputOf(tx, draft.threadId, {
				currentPayGbp: profile.currentPayGbp,
				floorGbp: profile.floorGbp,
			}),
		);
		if (!draftChecks(body, draft.kind, draft.variant, guard).every((c) => c.ok))
			return skip("checks_failed");

		if (
			(await sentOnLocalDay(tx, sub, draft.id, now, profile.timeZone)) >=
			profile.cap
		)
			return skip("cap_reached");

		const [replyTo] = await tx
			.select({ at: threadMessages.at })
			.from(threadMessages)
			.where(eq(threadMessages.id, draft.replyToMessageId));
		const [newer] = await tx
			.select({ id: threadMessages.id })
			.from(threadMessages)
			.where(
				and(
					eq(threadMessages.threadId, draft.threadId),
					eq(threadMessages.direction, "in"),
					ne(threadMessages.id, draft.replyToMessageId),
					...(replyTo ? [gt(threadMessages.at, replyTo.at)] : []),
				),
			)
			.limit(1);
		if (newer || !replyTo) return skip("recruiter_wrote");

		// `approved_at` and `sending_at` come from the database clock, as the
		// Approval's do: `draft.send` compares `sending_at` with SQL now().
		// There is no hold, since no tap is there to take back.
		const [moved] = await tx
			.update(drafts)
			.set({
				state: "sending",
				sentBy: "auto_probe",
				approvedAt: sql`now()`,
				sendingAt: sql`now()`,
				bodySent: body,
				outgoingMessageId: newMessageId(row.mailboxAddress),
				sendError: null,
			})
			.where(and(eq(drafts.id, draft.id), eq(drafts.state, "waiting")))
			.returning({ id: drafts.id });
		if (!moved) return { sent: false, reason: "not_waiting" };
		await deps.send.send("draft.send", { draftId: moved.id }, { tx });
		await publishToUser(tx, sub, [
			inboxKeys.all,
			inboxKeys.thread(draft.threadId),
			briefKeys.all,
		]);
		log.info("auto probe sending", { draft_id: draft.id });
		return { sent: true };
	});
}

/** A due Auto Probe still `waiting` this long after `auto_send_at` lost its job. */
export const AUTO_PROBE_LOST_AFTER_MS =
	QUEUES["draft.auto-probe"].expireInSeconds * 1000;

/**
 * Runs `runAutoProbe` for every Draft still `waiting` with `auto_send_at`
 * over `AUTO_PROBE_LOST_AFTER_MS` ago: its job failed or never ran. Each
 * one sends or goes back to waiting for Approval, so it no longer shows
 * "Sends at" nor holds a slot of that day's cap. A Draft whose rerun fails
 * stays as it is for the next run.
 */
export async function recoverLostAutoProbes(
	deps: Pick<WorkerDeps, "db" | "send" | "clock">,
): Promise<{ sent: number; held: number; failed: number }> {
	const cutoff = new Date(
		deps.clock.now().getTime() - AUTO_PROBE_LOST_AFTER_MS,
	);
	const lost = await deps.db
		.select({ id: drafts.id })
		.from(drafts)
		.where(
			and(
				eq(drafts.state, "waiting"),
				isNotNull(drafts.autoSendAt),
				lt(drafts.autoSendAt, cutoff),
			),
		);
	const tally = { sent: 0, held: 0, failed: 0 };
	for (const { id } of lost) {
		try {
			const outcome = await runAutoProbe(deps, id);
			if (outcome.sent) tally.sent += 1;
			else tally.held += 1;
		} catch (err) {
			tally.failed += 1;
			log.warn("lost auto probe could not be run again", {
				draft_id: id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return tally;
}

export function createAutoProbeHandlers(): Handlers<AutoProbeQueue> {
	return {
		"draft.auto-probe": async ({ draftId }, deps) => {
			await runAutoProbe(deps, draftId);
		},
	};
}
