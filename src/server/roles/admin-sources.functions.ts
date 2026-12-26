/**
 * Admin server functions for Job Sources (contracts/server-functions.md,
 * "Admin"): `adminJobSources` and `adminRunSource`. Each checks the Admin
 * on the server (`access.single-admin`); anyone else gets 403.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { ApiError } from "@viktorbarzin/runtime";
import { z } from "zod";

import { appAuth, requireMember } from "../auth.server";
import type { JobSourceSlug } from "../db/schema.server";
import { pool } from "../db.server";
import { webJobs } from "../jobs/send.server";
import {
	type JobSourceView,
	listJobSources,
	queueForSource,
} from "./admin-sources.server";

export type { JobSourceRunView, JobSourceView } from "./admin-sources.server";

const SLUGS = [
	"greenhouse",
	"lever",
	"ashby",
	"hn",
	"linkedin_guest",
	"changedetection",
	"levels_fyi",
	"uk_robert_walters",
	"uk_hays",
	"recruiter_mail",
] as const satisfies readonly JobSourceSlug[];

export const adminJobSources = createServerFn({ method: "GET" }).handler(
	async (): Promise<JobSourceView[]> => {
		const user = await requireMember(getRequest());
		await appAuth.requireAdmin(user);
		return listJobSources(pool.getDb());
	},
);

/** Sends the `collect.*` job for the Job Source; a run already queued is left as it is. */
export const adminRunSource = createServerFn({ method: "POST" })
	.validator(z.object({ slug: z.enum(SLUGS) }))
	.handler(async ({ data }): Promise<{ ok: true }> => {
		const user = await requireMember(getRequest());
		await appAuth.requireAdmin(user);
		const queue = queueForSource(data.slug);
		if (!queue)
			throw new ApiError(
				422,
				"not_runnable",
				`${data.slug} has no schedule to run`,
			);
		await webJobs.send(queue, {});
		return { ok: true };
	});
