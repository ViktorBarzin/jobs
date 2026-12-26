/**
 * Company Research server functions (contracts/server-functions.md):
 * `requestResearch` (`research.on-demand`, `research.cache-24h`) and
 * `getResearch`, the latest report for a thread's company, for the
 * ResearchPanel. Both 404 on another User's thread (`access.own-data-only`).
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { webJobs } from "../jobs/send.server";
import { requireUserSub } from "../me.server";
import {
	type ResearchView,
	requestResearchFor,
	researchForThread,
} from "./research.server";

export type { ResearchView } from "./research.server";

const threadInput = z.object({ threadId: z.uuid() });

export const requestResearch = createServerFn({ method: "POST" })
	.validator(threadInput)
	.handler(async ({ data }): Promise<{ id: string; cached: boolean }> => {
		const { sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		const outside = externals(db);
		return requestResearchFor(
			{ db, llm: outside.llm, send: webJobs, now: outside.clock.now() },
			sub,
			data.threadId,
		);
	});

export const getResearch = createServerFn({ method: "GET" })
	.validator(threadInput)
	.handler(async ({ data }): Promise<ResearchView> => {
		const { sub } = await requireUserSub(getRequest());
		return researchForThread(pool.getDb(), sub, data.threadId);
	});
