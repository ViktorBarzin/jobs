/**
 * The Brief and the Auto Probe switch (spec 002 contracts/auto-probe.md):
 * `brief.edit`, `autoprobe.default-off`, `autoprobe.switch-off`,
 * `autoprobe.daily-cap`. One `profiles` row per User; every statement
 * filters on the caller's `sub`, and every write publishes inside its
 * transaction. Auto Probe is on only while a Brief exists: clearing the
 * Brief runs `autoProbeOff`, which turns every scheduled Auto Probe into a
 * Draft waiting for Approval.
 */
import { and, eq, isNotNull } from "drizzle-orm";

import {
	type AutoProbeInput,
	type BriefState,
	type BriefValues,
	DEFAULT_DAILY_CAP,
	type SaveBriefResult,
	type SetAutoProbeResult,
} from "#/lib/brief";
import { briefKeys, inboxKeys, profileKeys } from "#/lib/query-keys";
import { drafts, profiles } from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { autoProbeCountOnLocalDay } from "../inbox/auto-probe-state.server";
import { publishToUser } from "../publish.server";

const DEFAULT_TIME_ZONE = "Europe/London";

/** The Brief page's state; a User with no Profile row gets the defaults. */
export async function getBrief(
	db: Db | Tx,
	sub: string,
	now: Date,
): Promise<BriefState> {
	const [row] = await db
		.select({
			brief: profiles.brief,
			timeZone: profiles.timeZone,
			enabled: profiles.autoProbeEnabled,
			enabledAt: profiles.autoProbeEnabledAt,
			dailyCap: profiles.autoProbeDailyCap,
		})
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	const timeZone = row?.timeZone ?? DEFAULT_TIME_ZONE;
	const enabled = row?.enabled ?? false;
	return {
		brief: row?.brief ?? null,
		autoProbe: {
			enabled,
			enabledAt: enabled ? (row?.enabledAt?.toISOString() ?? null) : null,
			dailyCap: row?.dailyCap ?? DEFAULT_DAILY_CAP,
		},
		timeZone,
		sentToday: await autoProbeCountOnLocalDay(db, sub, now, timeZone),
	};
}

/**
 * Switches Auto Probe off for the User (`autoprobe.switch-off`): the flag
 * and its start time go, and every waiting Draft loses `auto_send_at`, so
 * each scheduled Auto Probe waits for Approval. Sent rows keep theirs. Run
 * it inside the caller's transaction.
 */
export async function autoProbeOff(
	tx: Tx,
	sub: string,
	source: string | null = null,
): Promise<void> {
	await tx
		.update(profiles)
		.set({
			autoProbeEnabled: false,
			autoProbeEnabledAt: null,
			updatedAt: new Date(),
		})
		.where(eq(profiles.userSub, sub));
	await tx
		.update(drafts)
		.set({ autoSendAt: null })
		.where(
			and(
				eq(drafts.userSub, sub),
				eq(drafts.state, "waiting"),
				isNotNull(drafts.autoSendAt),
			),
		);
	await publishToUser(
		tx,
		sub,
		[inboxKeys.all, profileKeys.all, briefKeys.all],
		source,
	);
}

/** Saves the Brief; an empty one (null after parsing) clears it and switches Auto Probe off. */
export async function saveBrief(
	db: Db,
	sub: string,
	values: BriefValues,
	source: string | null = null,
): Promise<SaveBriefResult> {
	await db.transaction(async (tx) => {
		await writeBrief(tx, sub, values.brief);
		if (values.brief === null) await autoProbeOff(tx, sub, source);
		await publishToUser(tx, sub, [briefKeys.all, profileKeys.all], source);
	});
	return { ok: true };
}

/** Upserts `profiles.brief` inside the caller's transaction (also the Setup Interview's Save). */
export async function writeBrief(
	tx: Tx,
	sub: string,
	brief: string | null,
): Promise<void> {
	const fields = { brief, updatedAt: new Date() };
	await tx
		.insert(profiles)
		.values({ userSub: sub, ...fields })
		.onConflictDoUpdate({ target: profiles.userSub, set: fields });
}

/**
 * Switches Auto Probe on or off and sets the daily cap. On needs a Brief
 * (`autoprobe.default-off`); switching on records `auto_probe_enabled_at`,
 * kept while it stays on, so mail before it is never Auto Probed.
 */
export async function setAutoProbe(
	db: Db,
	sub: string,
	input: AutoProbeInput,
	now: Date,
	source: string | null = null,
): Promise<SetAutoProbeResult> {
	return db.transaction(async (tx) => {
		await tx
			.insert(profiles)
			.values({ userSub: sub })
			.onConflictDoNothing({ target: profiles.userSub });
		const [row] = await tx
			.select({
				brief: profiles.brief,
				enabled: profiles.autoProbeEnabled,
				enabledAt: profiles.autoProbeEnabledAt,
			})
			.from(profiles)
			.where(eq(profiles.userSub, sub))
			.for("update");
		if (!row) throw new Error("the Profile was not created");
		if (input.enabled && row.brief === null)
			return { ok: false, reason: "no_brief" } as const;
		if (!input.enabled) await autoProbeOff(tx, sub, source);
		await tx
			.update(profiles)
			.set({
				autoProbeDailyCap: input.dailyCap,
				...(input.enabled
					? {
							autoProbeEnabled: true,
							autoProbeEnabledAt: row.enabled ? (row.enabledAt ?? now) : now,
						}
					: {}),
				updatedAt: now,
			})
			.where(eq(profiles.userSub, sub));
		await publishToUser(tx, sub, [briefKeys.all, profileKeys.all], source);
		return { ok: true } as const;
	});
}
