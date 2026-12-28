/**
 * The Probe Topics on the Profile (`profile.probe-topics`): read and check,
 * one column (`profiles.probe_topics`). The shape, the limits and the
 * always-ticked pay band are `probeTopicsInput` (lib/probe-topics.ts); this
 * adds the check that needs the User's private numbers: an own line goes
 * into every Probe Reply, so it must pass the numbers guard every Probe
 * Reply passes (`draft.no-user-numbers`): no money amount, no figure near
 * the User's current pay or Floor. Every Profile write (`saveProfile`,
 * `saveInterview`) stores topics only through `topicsToStore`.
 */
import { eq } from "drizzle-orm";

import {
	DEFAULT_PROBE_TOPICS,
	type ProbeTopics,
	parseStoredProbeTopics,
	type TopicsRefused,
} from "#/lib/probe-topics";
import { profiles } from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { type GuardProfile, guardDraft } from "../drafts/guard";

export type ProbeTopicsCheck =
	| { ok: true; topics: ProbeTopics }
	| TopicsRefused;

/**
 * Checks parsed Probe Topics against the User's current pay and Floor: each
 * own line is refused if it states a money amount or a figure within 5% of
 * either. Pure; the caller passes the numbers it is about to store, so a
 * form that saves a new Floor with the topics checks against the new one.
 */
export function validateProbeTopics(
	topics: ProbeTopics,
	numbers: GuardProfile,
): ProbeTopicsCheck {
	const refused = topics.own.flatMap((line, index) =>
		guardDraft(line, { recruiterText: "", profile: numbers }).ok
			? []
			: [
					{
						index,
						message: `Own line ${index + 1} states a money amount or a number near your pay or Floor; Probe Topics carry no numbers about you.`,
					},
				],
	);
	return refused.length === 0 ? { ok: true, topics } : { ok: false, refused };
}

/** The User's Probe Topics; the default before a Profile exists. */
export async function getProbeTopics(
	db: Db | Tx,
	sub: string,
): Promise<ProbeTopics> {
	const [row] = await db
		.select({ probeTopics: profiles.probeTopics })
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	return row ? parseStoredProbeTopics(row.probeTopics) : DEFAULT_PROBE_TOPICS;
}

/**
 * The Probe Topics a Profile write leaves stored, checked against the pay
 * and Floor it leaves stored: the given topics, or the stored ones when the
 * write gives none, so a new Floor near a stored own line is refused too.
 * Call it inside the write's transaction; a refusal must save nothing.
 */
export async function topicsToStore(
	tx: Tx,
	sub: string,
	given: ProbeTopics | undefined,
	numbers: GuardProfile,
): Promise<ProbeTopicsCheck> {
	return validateProbeTopics(given ?? (await getProbeTopics(tx, sub)), numbers);
}
