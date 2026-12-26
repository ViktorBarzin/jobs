/**
 * `getMarket` (contracts/server-functions.md): the Market Buckets in GBP
 * from the research R9 query. Shared data: any member sees the same
 * figures, and the return type holds no Recruiter Thread, recruiter or User
 * field (`access.own-data-only`).
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { pool } from "../db.server";
import { requireUserSub } from "../me.server";
import { loadMarket, type MarketPage } from "./market.server";

export type { HiddenMarketBucket, MarketPage } from "./market.server";

export const getMarket = createServerFn({ method: "GET" })
	.validator(
		z.object({
			company: z.string().min(1).max(200).optional(),
			level: z.string().max(32).optional(),
			location: z.string().min(1).max(32).optional(),
		}),
	)
	.handler(async ({ data }): Promise<MarketPage> => {
		await requireUserSub(getRequest());
		return loadMarket(pool.getDb(), data);
	});
