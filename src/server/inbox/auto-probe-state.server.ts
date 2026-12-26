/**
 * The Inbox side of Auto Probe (spec 002 contracts/auto-probe.md): Cancel
 * turns a scheduled Auto Probe into a Draft waiting for Approval
 * (`autoprobe.cancel`), and the cap count is the number of the User's
 * Drafts whose `auto_send_at` falls inside one local day
 * (`autoprobe.daily-cap`). Scheduling (`thread.process`) and the send
 * (`runAutoProbe`) read the same count, so the three agree.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { and, count, eq, gte, isNotNull, lt } from "drizzle-orm";

import { briefKeys, inboxKeys } from "#/lib/query-keys";
import { localDay, localDayBounds } from "#/lib/send-window";
import { drafts } from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { publishToUser } from "../publish.server";

export type CancelAutoProbeResult =
	| { ok: true }
	/** The Draft is not a waiting, scheduled Auto Probe: never scheduled, already cancelled or already sent. */
	| { ok: false; reason: "not_scheduled" };

/**
 * Clears `auto_send_at` on the User's waiting Draft, so it waits for
 * Approval. The `draft.auto-probe` job still runs and finds nothing to
 * send. Another User's Draft, or none, is 404.
 */
export async function cancelAutoProbeFor(
	db: Db,
	sub: string,
	draftId: string,
	source: string | null = null,
): Promise<CancelAutoProbeResult> {
	const [own] = await db
		.select({ threadId: drafts.threadId })
		.from(drafts)
		.where(and(eq(drafts.id, draftId), eq(drafts.userSub, sub)));
	if (!own) throw new ApiError(404, "not_found", "no such Draft");
	return db.transaction(async (tx) => {
		const [cancelled] = await tx
			.update(drafts)
			.set({ autoSendAt: null })
			.where(
				and(
					eq(drafts.id, draftId),
					eq(drafts.userSub, sub),
					eq(drafts.state, "waiting"),
					isNotNull(drafts.autoSendAt),
				),
			)
			.returning({ id: drafts.id });
		if (!cancelled) return { ok: false, reason: "not_scheduled" } as const;
		await publishToUser(
			tx,
			sub,
			[inboxKeys.all, inboxKeys.thread(own.threadId), briefKeys.all],
			source,
		);
		return { ok: true } as const;
	});
}

/**
 * The cap count: the User's Drafts with `auto_send_at` inside the local day
 * (in `tz`) that holds `at`, scheduled and sent alike. Pass the transaction
 * that schedules or sends, so the count and the write see the same rows.
 */
export async function autoProbeCountOnLocalDay(
	db: Db | Tx,
	sub: string,
	at: Date,
	tz: string,
): Promise<number> {
	const { start, end } = localDayBounds(localDay(at, tz), tz);
	const [row] = await db
		.select({ n: count() })
		.from(drafts)
		.where(
			and(
				eq(drafts.userSub, sub),
				gte(drafts.autoSendAt, start),
				lt(drafts.autoSendAt, end),
			),
		);
	return row?.n ?? 0;
}
