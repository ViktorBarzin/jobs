/**
 * Worker entrypoint, bundled into .output/entrypoints/worker.js and run as
 * the `jobs-worker` Deployment (research R11, contracts/jobs.md):
 *
 *   bun .output/entrypoints/worker.js
 *
 * JOB_POOL_MAX connections in all (default 3): one for pg-boss, the rest
 * for Drizzle. SIGTERM stops taking jobs, lets running ones finish for up to
 * 60 s, then closes the pool (termination grace 75 s).
 *
 * Env (env.server.ts): DATABASE_URL, DATABASE_PASSWORD_FILE, JOB_POOL_MAX,
 * APP_ENCRYPTION_KEY(_PREVIOUS), GOOGLE_CLIENT_ID/SECRET, CLAUDE_AGENT_URL,
 * CLAUDE_AGENT_TOKEN, SMTP_*, MAILBOX_HOST_ALIASES, CDIO_*, PUBLIC_ORIGINS,
 * and in tests NODE_ENV=test FAKE_EXTERNALS=fixtures FAKE_STATE_DIR.
 */
import {
	getLogger,
	installJsonConsole,
	setLogService,
} from "@viktorbarzin/log";
import { createSqlClient } from "@viktorbarzin/pg";
import { drizzle } from "drizzle-orm/bun-sql";
import { PgBoss } from "pg-boss";

import { app } from "#/app.config";
import { assertBunVersion } from "#/lib/bun-version";
import * as schema from "#/server/db/schema.server";
import {
	assertPublicBaseUrl,
	jobPoolMax,
	pgSettings,
	serviceInfo,
} from "#/server/env.server";
import { externals } from "#/server/externals/index.server";
import { createHandlers, createSeams } from "#/server/jobs/registry.server";
import { bossSender } from "#/server/jobs/send.server";
import {
	bossOptions,
	drizzlePoolMax,
	startWorker,
} from "#/server/jobs/worker.server";

assertBunVersion(Bun.version);
assertPublicBaseUrl();
setLogService({ ...serviceInfo(), name: `${app.slug}-worker` });
installJsonConsole();
const log = getLogger(`${app.slug}.worker`);

const client = createSqlClient(pgSettings(), {
	max: drizzlePoolMax(jobPoolMax()),
});
const db = drizzle({ client, schema });
const boss = new PgBoss(bossOptions(pgSettings()));
boss.on("error", (err) => log.exception("pg-boss error", err));

await boss.start();
const outside = externals(db);
await startWorker(
	boss,
	{
		db,
		send: bossSender(async () => boss),
		externals: outside,
		...createSeams(),
		clock: outside.clock,
	},
	createHandlers(),
);

let stopping = false;
async function stop(signal: string) {
	if (stopping) return;
	stopping = true;
	log.info("worker stopping", { signal });
	await boss.stop({ graceful: true, timeout: 60_000 });
	await client.close();
	process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
