/** `adminUsage` (contracts/server-functions.md): the Admin only; counts, no content. */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { appAuth, requireMember } from "../auth.server";
import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { type AdminUsage, loadAdminUsage } from "./admin-usage.server";

export type { AdminUsage } from "./admin-usage.server";

export const adminUsage = createServerFn({ method: "GET" })
	.validator(z.object({ days: z.union([z.literal(7), z.literal(30)]) }))
	.handler(async ({ data }): Promise<AdminUsage> => {
		const user = await requireMember(getRequest());
		await appAuth.requireAdmin(user);
		const db = pool.getDb();
		return loadAdminUsage(db, data.days, externals(db).clock.now());
	});
