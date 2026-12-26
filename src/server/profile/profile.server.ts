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
import {
	DEFAULT_PROBE_TEMPLATE,
	missingProbeTopics,
	type ProbeTopic,
} from "#/lib/probe-template";
import { briefKeys, jobsKeys, meKeys, profileKeys } from "#/lib/query-keys";
import { memberChecks, profiles } from "../db/schema.server";
import type { Db } from "../db.server";
import { subOf } from "../me.server";
import { publishToUser } from "../publish.server";
import type { ProfileValues } from "./schemas";

export interface Profile {
	level: LevelSlug | null;
	currentPayGbp: number | null;
	floorGbp: number | null;
	targetLocations: string[];
	stack: string[];
	probeTemplate: string;
	digestEnabled: boolean;
	/** IANA name, default `Europe/London` (spec 002 `autoprobe.time-zone`). */
	timeZone: string;
}

export interface SavedProfile {
	ok: true;
	/** Topics the Probe Reply template no longer asks about: a warning, not a refusal (`draft.probe-template`). */
	missingTopics: ProbeTopic["id"][];
}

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
		targetLocations: row.targetLocations,
		stack: row.stack,
		probeTemplate: row.probeTemplate,
		digestEnabled: row.digestEnabled,
		timeZone: row.timeZone,
	};
}

export async function saveProfile(
	db: Db,
	sub: string,
	values: ProfileValues,
): Promise<SavedProfile> {
	await db.transaction(async (tx) => {
		// An omitted time zone keeps the stored one (the default on insert).
		const { timeZone, ...rest } = values;
		const fields = {
			...rest,
			...(timeZone === undefined ? {} : { timeZone }),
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
	});
	return {
		ok: true,
		missingTopics: missingProbeTopics(values.probeTemplate).map((t) => t.id),
	};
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
