/**
 * `getMe` (contracts/server-functions.md): who the caller is and what they
 * have set up. Safe to import from components: Start replaces the handler
 * with an RPC stub in the client bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { pool } from "./db.server";
import { loadMe, type Me, requireUserSub } from "./me.server";

export type { Me } from "./me.server";

export const getMe = createServerFn({ method: "GET" }).handler(
	async (): Promise<Me> => {
		const { user } = await requireUserSub(getRequest());
		return loadMe(pool.getDb(), user);
	},
);
