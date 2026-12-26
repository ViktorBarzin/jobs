/**
 * Admin Operations (contracts/server-functions.md, Admin):
 * `adminRekeyCredentials` re-encrypts every stored credential with the
 * current key (`mailbox.encrypted-credentials`), and
 * `adminSyncChangedetection` creates the missing changedetection.io watches
 * (`jobs.sources`). Both are the Admin's only (`access.single-admin`).
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import type { AuthUser } from "@viktorbarzin/auth";

import { appAuth, requireMember } from "../auth.server";
import { pool } from "../db.server";
import { changedetectionSettings } from "../env.server";
import { externals } from "../externals/index.server";
import { type AdminCheck, asAdmin } from "./admin-ops.server";
import {
	cdioConfig,
	type SyncResult,
	syncChangedetection,
} from "./changedetection-sync.server";
import { type RekeyResult, rekeyCredentials } from "./rekey.server";

const adminCheck: AdminCheck<AuthUser> = {
	requireMember,
	requireAdmin: (user) => appAuth.requireAdmin(user),
};

export const adminRekeyCredentials = createServerFn({
	method: "POST",
}).handler(
	(): Promise<RekeyResult> =>
		asAdmin(adminCheck, getRequest(), () => rekeyCredentials(pool.getDb())),
);

export const adminSyncChangedetection = createServerFn({
	method: "POST",
}).handler(
	(): Promise<SyncResult> =>
		asAdmin(adminCheck, getRequest(), () => {
			const config = cdioConfig(changedetectionSettings());
			return syncChangedetection(externals(pool.getDb()).http, config);
		}),
);
