/**
 * The worker on pg-boss (research R11, contracts/jobs.md "Worker settings"):
 * creates every queue, sets every schedule, sends the `atStart` ones once,
 * and works each queue with its handler. A handler that throws fails only its own job; `retryLimit` 0
 * means the next schedule or poll is the retry.
 */
import { getLogger } from "@viktorbarzin/log";
import { type PgSettings, readPasswordFile } from "@viktorbarzin/pg";
import type { ConstructorOptions, PgBoss } from "pg-boss";

import type { WorkerDeps } from "../seams";
import {
	parsePayload,
	QUEUE_NAMES,
	QUEUES,
	type QueueName,
	queueSettings,
} from "./queues.server";
import { SCHEDULES } from "./schedules.server";
import type { Handlers, JobContext } from "./types";

const log = getLogger("jobs.worker");

/**
 * pg-boss's own connection: one `pg` connection beside the Drizzle pool of
 * JOB_POOL_MAX - 1. The password file is re-read on every connect, as the
 * app pool does. pg lets a connectionString override every field, and a URL
 * with no password sets the password to undefined, so with a password file
 * the URL's parts are passed instead.
 */
export function bossOptions(settings: PgSettings): ConstructorOptions {
	const common = { max: 1, schema: "pgboss", application_name: "jobs-worker" };
	const { passwordFile } = settings;
	if (!passwordFile) return { connectionString: settings.url, ...common };
	const url = new URL(settings.url);
	return {
		host: url.hostname,
		port: url.port ? Number(url.port) : 5432,
		user: decodeURIComponent(url.username),
		database: decodeURIComponent(url.pathname.slice(1)),
		password: () => readPasswordFile(passwordFile),
		...common,
	};
}

/** The worker's Drizzle pool: what JOB_POOL_MAX leaves after pg-boss's one connection. */
export function drizzlePoolMax(jobPoolMax: number): number {
	return Math.max(1, jobPoolMax - 1);
}

/** Creates the queue, or brings an existing one to these settings (the policy is set only at creation). */
async function ensureQueue(boss: PgBoss, name: QueueName): Promise<void> {
	const { policy, ...settable } = queueSettings(name);
	await boss.createQueue(name, { policy, ...settable });
	await boss.updateQueue(name, settable);
}

async function runOne<Q extends QueueName>(
	name: Q,
	handlers: Handlers<QueueName>,
	deps: WorkerDeps,
	job: { id: string; data: unknown; signal: AbortSignal },
): Promise<void> {
	const ctx: JobContext = { jobId: job.id, signal: job.signal };
	const handler: Handlers<Q>[Q] = handlers[name];
	const started = Date.now();
	try {
		await handler(parsePayload(name, job.data), deps, ctx);
		log.info("job done", {
			queue: name,
			job_id: job.id,
			ms: Date.now() - started,
		});
	} catch (err) {
		log.warn("job failed", {
			queue: name,
			job_id: job.id,
			error: err instanceof Error ? err.message : String(err),
		});
		throw err;
	}
}

/** Creates every queue and schedule and starts a worker per queue. */
export async function startWorker(
	boss: PgBoss,
	deps: WorkerDeps,
	handlers: Handlers<QueueName>,
): Promise<void> {
	for (const name of QUEUE_NAMES) await ensureQueue(boss, name);

	const wanted = new Set(SCHEDULES.map((s) => s.queue as string));
	for (const old of await boss.getSchedules())
		if (!wanted.has(old.name)) await boss.unschedule(old.name);
	for (const schedule of SCHEDULES)
		await boss.schedule(schedule.queue, schedule.cron, {}, { tz: schedule.tz });
	for (const schedule of SCHEDULES)
		if (schedule.atStart) await deps.send.send(schedule.queue, {});

	for (const name of QUEUE_NAMES)
		await boss.work(
			name,
			{
				localConcurrency: QUEUES[name].localConcurrency,
				batchSize: 1,
				...(QUEUES[name].group ? { groupConcurrency: 1 } : {}),
			},
			async ([job]) => {
				if (!job) return;
				await runOne(name, handlers, deps, job);
			},
		);
	log.info("worker started", {
		queues: QUEUE_NAMES.length,
		schedules: SCHEDULES.length,
	});
}
