/**
 * Profile, Digest and privacy server functions (contracts/server-functions.md,
 * "Account and setup"). Each reads and writes only the caller's row. Safe
 * to import from components: Start replaces the handlers with RPC stubs in
 * the client bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { requireUserSub } from "../me.server";
import {
	acceptPrivacy as accept,
	getOrCreateProfile,
	type Profile,
	recordDevMember,
	type SavedProfile,
	saveProfile as save,
	setDigest as saveDigest,
} from "./profile.server";
import { profileInput } from "./schemas";

export type { Profile, SavedProfile } from "./profile.server";

/** The caller's Profile, created with DEFAULT_PROBE_TEMPLATE on first read. */
export const getProfile = createServerFn({ method: "GET" }).handler(
	async (): Promise<Profile> => {
		const { user, sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		await recordDevMember(db, user, externals(db).clock.now());
		return getOrCreateProfile(db, sub);
	},
);

export const saveProfile = createServerFn({ method: "POST" })
	.validator(profileInput)
	.handler(async ({ data }): Promise<SavedProfile> => {
		const { sub } = await requireUserSub(getRequest());
		return save(pool.getDb(), sub, data);
	});

export const setDigest = createServerFn({ method: "POST" })
	.validator(z.object({ enabled: z.boolean() }))
	.handler(async ({ data }): Promise<{ ok: true }> => {
		const { sub } = await requireUserSub(getRequest());
		return saveDigest(pool.getDb(), sub, data.enabled);
	});

export const acceptPrivacy = createServerFn({ method: "POST" }).handler(
	async (): Promise<{ ok: true }> => {
		const { sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		return accept(db, sub, externals(db).clock.now());
	},
);
