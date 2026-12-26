/**
 * The Admin's Job Sources screen (`jobs.sources`, `outcome.jobs-parity`):
 * each Job Source with its last status and its last 8 runs, and Run now,
 * which sends the `collect.*` job that serves it.
 */
import { asc, desc, eq } from "drizzle-orm";
import {
	type JobSourceRunStatus,
	type JobSourceSlug,
	type JobSourceStatus,
	jobSourceRuns,
	jobSources,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import type { CollectQueue } from "../jobs/queues.server";

export const RUNS_SHOWN = 8;

export interface JobSourceRunView {
	startedAt: Date;
	finishedAt: Date | null;
	status: JobSourceRunStatus;
	requests: number;
	rolesUpserted: number;
	pointsUpserted: number;
	error: string | null;
}

export interface JobSourceView {
	slug: JobSourceSlug;
	produces: "roles" | "comp_points";
	enabled: boolean;
	cron: string | null;
	lastRunAt: Date | null;
	lastStatus: JobSourceStatus | null;
	lastError: string | null;
	lastCount: number | null;
	/** The queue Run now sends; null for sources no schedule runs. */
	queue: CollectQueue | null;
	runs: JobSourceRunView[];
}

const QUEUE_FOR: Readonly<Record<JobSourceSlug, CollectQueue | null>> = {
	greenhouse: "collect.ats",
	lever: "collect.ats",
	ashby: "collect.ats",
	hn: "collect.hn",
	linkedin_guest: "collect.linkedin_guest",
	levels_fyi: "collect.levels_fyi",
	uk_robert_walters: "collect.uk_surveys",
	uk_hays: "collect.uk_surveys",
	changedetection: null,
	recruiter_mail: null,
};

/** The `collect.*` queue that runs this Job Source, or null (webhook-fed or never scheduled). */
export function queueForSource(slug: JobSourceSlug): CollectQueue | null {
	return QUEUE_FOR[slug];
}

export async function listJobSources(db: Db | Tx): Promise<JobSourceView[]> {
	const sources = await db
		.select()
		.from(jobSources)
		.orderBy(asc(jobSources.id));
	return Promise.all(
		sources.map(async (source): Promise<JobSourceView> => {
			const runs = await db
				.select({
					startedAt: jobSourceRuns.startedAt,
					finishedAt: jobSourceRuns.finishedAt,
					status: jobSourceRuns.status,
					requests: jobSourceRuns.requests,
					rolesUpserted: jobSourceRuns.rolesUpserted,
					pointsUpserted: jobSourceRuns.pointsUpserted,
					error: jobSourceRuns.error,
				})
				.from(jobSourceRuns)
				.where(eq(jobSourceRuns.jobSourceId, source.id))
				.orderBy(desc(jobSourceRuns.startedAt), desc(jobSourceRuns.id))
				.limit(RUNS_SHOWN);
			return {
				slug: source.slug,
				produces: source.produces,
				enabled: source.enabled,
				cron: source.cron,
				lastRunAt: source.lastRunAt,
				lastStatus: source.lastStatus,
				lastError: source.lastError,
				lastCount: source.lastCount,
				queue: queueForSource(source.slug),
				runs,
			};
		}),
	);
}
