/**
 * The sources-roles unit's jobs (contracts/jobs.md): the `collect.*` Job
 * Sources, changedetection notifications and the daily FX refresh. Each
 * `collect.*` run writes `job_source_runs` and ends at once with status
 * `skipped` when its Job Source is turned off (collect.server.ts).
 */

import type { Handlers, JobContext, SourcesQueue } from "../jobs/types";
import type { WorkerDeps } from "../seams";
import {
	collectAts,
	collectCdio,
	collectHn,
	collectLevelsFyi,
	collectLinkedin,
	collectUkSurveys,
	refreshFx,
	type SourceContext,
} from "./collect.server";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(signal.reason);
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

function contextOf(deps: WorkerDeps, job: JobContext): SourceContext {
	return {
		db: deps.db,
		http: deps.externals.http,
		clock: deps.clock,
		signal: job.signal,
		// The fixture fakes answer at once; the gaps exist for the real sites.
		pause: deps.externals.fake ? async () => {} : (ms) => sleep(ms, job.signal),
	};
}

export function createSourcesHandlers(): Handlers<SourcesQueue> {
	return {
		"collect.ats": (_data, deps, job) => collectAts(contextOf(deps, job)),
		"collect.hn": (_data, deps, job) => collectHn(contextOf(deps, job)),
		"collect.linkedin_guest": (_data, deps, job) =>
			collectLinkedin(contextOf(deps, job)),
		"collect.levels_fyi": (_data, deps, job) =>
			collectLevelsFyi(contextOf(deps, job)),
		"collect.uk_surveys": (_data, deps, job) =>
			collectUkSurveys(contextOf(deps, job)),
		"cdio.notification": (data, deps, job) =>
			collectCdio(contextOf(deps, job), data),
		"fx.refresh": async (_data, deps, job) => {
			await refreshFx(contextOf(deps, job));
		},
	};
}
