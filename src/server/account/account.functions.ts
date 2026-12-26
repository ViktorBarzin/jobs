/**
 * `deleteAccount` (contracts/server-functions.md, `account.delete`): the
 * User types "delete my account", every row of theirs goes (account.server.ts),
 * the session cookies are cleared and the browser lands on /goodbye with a
 * full page load, so no cached data of theirs stays in the tab.
 */
import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import {
	deleteCookie,
	getCookies,
	getRequest,
} from "@tanstack/react-start/server";
import { z } from "zod";

import { app } from "#/app.config";
import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { requireUserSub } from "../me.server";
import { deleteAccountData } from "./account.server";

/** What the User types to confirm. */
export const DELETE_CONFIRMATION = "delete my account";

export const deleteAccount = createServerFn({ method: "POST" })
	.validator(z.object({ confirm: z.literal(DELETE_CONFIRMATION) }))
	.handler(async (): Promise<never> => {
		const { sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		await deleteAccountData(db, externals(db).google, sub);
		const prefix = `__Host-${app.slug}.`;
		for (const name of Object.keys(getCookies()))
			if (name.startsWith(prefix))
				deleteCookie(name, {
					path: "/",
					secure: true,
					httpOnly: true,
					sameSite: "lax",
				});
		throw redirect({ to: "/goodbye", reloadDocument: true });
	});
