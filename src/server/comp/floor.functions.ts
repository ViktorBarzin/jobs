/**
 * `getMyFloor`: only the caller's Floor, fetched when they press "Show my
 * Floor" (`profile.floor-private`). It takes no input, so it cannot be
 * asked for anyone else's.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { pool } from "../db.server";
import { requireUserSub } from "../me.server";
import { loadMyFloor, type MyFloor } from "./floor.server";

export type { MyFloor } from "./floor.server";

export const getMyFloor = createServerFn({ method: "GET" }).handler(
	async (): Promise<MyFloor> => {
		const { sub } = await requireUserSub(getRequest());
		return loadMyFloor(pool.getDb(), sub);
	},
);
