/**
 * Typed job sending for the web server and the worker. Inside a
 * transaction, pass `{ tx }`: the job is inserted through that transaction
 * (pg-boss `fromDrizzle`), so it exists only if the write commits (research
 * R11). The web server's sender runs on the app pool (`fromBunSql`) and opens
 * no connection of its own; it never supervises, schedules or migrates.
 */
import { getLogger } from "@viktorbarzin/log";
import { sql } from "drizzle-orm";
import { fromBunSql, fromDrizzle, PgBoss } from "pg-boss";

import type { Tx } from "../db.server";
import {
	jobOptions,
	type Payload,
	parsePayload,
	type QueueName,
} from "./queues.server";

export interface SendJobOptions {
	/** Send inside this transaction: the job exists only if it commits. */
	tx?: Tx;
	/** Start no earlier than this. */
	startAfter?: Date;
}

export interface JobSender {
	/** The job id; null when an exclusive queue already holds a job with the same key. */
	send<Q extends QueueName>(
		name: Q,
		data: Payload<Q>,
		options?: SendJobOptions,
	): Promise<string | null>;
}

/** A JobSender over a started PgBoss (the worker's, or the web server's send-only one). */
export function bossSender(boss: () => Promise<PgBoss>): JobSender {
	return {
		async send(name, data, options = {}) {
			const payload = parsePayload(name, data);
			const instance = await boss();
			return instance.send(name, payload, {
				...jobOptions(name, payload),
				...(options.startAfter ? { startAfter: options.startAfter } : {}),
				...(options.tx ? { db: fromDrizzle(options.tx, sql) } : {}),
			});
		},
	};
}

const log = getLogger("jobs.send");
let webBoss: Promise<PgBoss> | null = null;

/**
 * The web server's sender, on the app pool. Imported lazily so the worker
 * bundle never touches the web pool.
 */
export const webJobs: JobSender = bossSender(() => {
	webBoss ??= (async () => {
		const { pool } = await import("../db.server");
		const boss = new PgBoss({
			db: fromBunSql(pool.getClient()),
			schema: "pgboss",
			supervise: false,
			schedule: false,
			migrate: false,
			registerInstance: false,
		});
		boss.on("error", (err) => log.exception("pg-boss sender error", err));
		await boss.start();
		return boss;
	})().catch((err: unknown) => {
		webBoss = null;
		throw err;
	});
	return webBoss;
});
