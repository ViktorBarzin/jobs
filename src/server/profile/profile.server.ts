/**
 * The Profile (`profile.fields`), the Digest switch (`digest.opt-out`) and
 * the privacy acceptance (`access.privacy-page`), one row per User in
 * `profiles`. Every statement filters on the caller's `sub`, and every write
 * publishes inside its transaction. The Floor is returned only here, to its
 * own User (`profile.floor-private`).
 */
import type { AuthUser } from "@viktorbarzin/auth";
import { eq, sql } from "drizzle-orm";

import { isLevelSlug, type LevelSlug } from "#/lib/levels";
import type { PlaceView } from "#/lib/places";
import {
	DEFAULT_PROBE_TEMPLATE,
	type TemplateGap,
	templateGaps,
} from "#/lib/probe-template";
import {
	type ProbeTopics,
	parseStoredProbeTopics,
	type TopicsRefused,
} from "#/lib/probe-topics";
import { briefKeys, jobsKeys, meKeys, profileKeys } from "#/lib/query-keys";
import { memberChecks, profiles } from "../db/schema.server";
import type { Db } from "../db.server";
import { subOf } from "../me.server";
import { checkPlaceIds, placesByIds } from "../places/places.server";
import { publishToUser } from "../publish.server";
import { topicsToStore } from "./probe-topics.server";
import type { ProfileValues } from "./schemas";

export interface Profile {
	level: LevelSlug | null;
	currentPayGbp: number | null;
	floorGbp: number | null;
	/** `profile.location-search`: the target Places, in the order chosen. */
	targetPlaces: PlaceView[];
	stack: string[];
	probeTemplate: string;
	digestEnabled: boolean;
	/** IANA name, default `Europe/London` (spec 002 `autoprobe.time-zone`). */
	timeZone: string;
	/** What the Probe Reply asks about (`profile.probe-topics`). */
	probeTopics: ProbeTopics;
}

/**
 * A saved Profile, or an own Probe Topic line the numbers guard refused, in
 * which case nothing was saved (`profile.probe-topics`).
 */
export type SavedProfile =
	| {
			ok: true;
			/**
			 * What the Probe Reply template lacks: `["topics"]` when it has no
			 * `{topics}` placeholder. A warning, not a refusal (`draft.topics-placeholder`).
			 */
			missingTopics: TemplateGap["id"][];
	  }
	| TopicsRefused;

/**
 * The dev user (DEV_USER, sign-in off) is the Admin in the UI, but the
 * worker reads the Admin from `member_checks`, which only a real sign-in
 * writes. This writes that row for the dev user, so Settings and the worker
 * agree (`llm.admin-house-model`). Any other sign-in changes nothing.
 */
export async function recordDevMember(
	db: Db,
	user: Pick<AuthUser, "via" | "sub" | "username" | "admin">,
	at: Date,
): Promise<void> {
	if (user.via !== "dev") return;
	const check = {
		username: user.username,
		member: true,
		admin: user.admin,
		source: "dev",
		checkedAt: at,
	};
	await db
		.insert(memberChecks)
		.values({ sub: subOf(user), ...check })
		.onConflictDoUpdate({ target: memberChecks.sub, set: check });
}

/** The Profile, created with the defaults on first read. */
export async function getOrCreateProfile(
	db: Db,
	sub: string,
): Promise<Profile> {
	await db
		.insert(profiles)
		.values({ userSub: sub, probeTemplate: DEFAULT_PROBE_TEMPLATE })
		.onConflictDoNothing({ target: profiles.userSub });
	const [row] = await db
		.select()
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	if (!row) throw new Error("the Profile was not created");
	return {
		level: row.level && isLevelSlug(row.level) ? row.level : null,
		currentPayGbp: row.currentPayGbp,
		floorGbp: row.floorGbp,
		targetPlaces: await placesByIds(db, row.targetPlaces),
		stack: row.stack,
		probeTemplate: row.probeTemplate,
		digestEnabled: row.digestEnabled,
		timeZone: row.timeZone,
		probeTopics: parseStoredProbeTopics(row.probeTopics),
	};
}

export async function saveProfile(
	db: Db,
	sub: string,
	values: ProfileValues,
): Promise<SavedProfile> {
	return db.transaction(async (tx) => {
		// An omitted time zone or Probe Topics keep the stored ones (the
		// defaults on insert); the topics are checked against the pay and
		// Floor this save stores.
		const { timeZone, probeTopics, targetPlaces, ...rest } = values;
		const topics = await topicsToStore(tx, sub, probeTopics, rest);
		if (!topics.ok) return topics;
		const fields = {
			...rest,
			...(targetPlaces === undefined
				? {}
				: { targetPlaces: await checkPlaceIds(tx, targetPlaces) }),
			...(timeZone === undefined ? {} : { timeZone }),
			...(probeTopics === undefined ? {} : { probeTopics: topics.topics }),
			updatedAt: new Date(),
		};
		await tx
			.insert(profiles)
			.values({ userSub: sub, ...fields })
			.onConflictDoUpdate({ target: profiles.userSub, set: fields });
		// Roles are ranked by the Profile, so the User's Roles list refreshes
		// too; the Brief page shows the time zone.
		await publishToUser(tx, sub, [
			profileKeys.all,
			meKeys.all,
			jobsKeys.all,
			briefKeys.all,
		]);
		return {
			ok: true,
			missingTopics: templateGaps(values.probeTemplate).map((t) => t.id),
		} as const;
	});
}

export async function setDigest(
	db: Db,
	sub: string,
	enabled: boolean,
): Promise<{ ok: true }> {
	await db.transaction(async (tx) => {
		const fields = { digestEnabled: enabled, updatedAt: new Date() };
		await tx
			.insert(profiles)
			.values({ userSub: sub, ...fields })
			.onConflictDoUpdate({ target: profiles.userSub, set: fields });
		await publishToUser(tx, sub, [profileKeys.all]);
	});
	return { ok: true };
}

/** Sets `privacy_accepted_at` once; accepting again keeps the first time. */
export async function acceptPrivacy(
	db: Db,
	sub: string,
	now: Date,
): Promise<{ ok: true }> {
	await db.transaction(async (tx) => {
		await tx
			.insert(profiles)
			.values({ userSub: sub, privacyAcceptedAt: now })
			.onConflictDoUpdate({
				target: profiles.userSub,
				set: {
					privacyAcceptedAt: sql`coalesce(${profiles.privacyAcceptedAt}, excluded.privacy_accepted_at)`,
					updatedAt: now,
				},
			});
		await publishToUser(tx, sub, [meKeys.all, profileKeys.all]);
	});
	return { ok: true };
}
