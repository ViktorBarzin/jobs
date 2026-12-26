/**
 * The one-off legacy import (research R8). Bundled into
 * .output/entrypoints/import-legacy.js and run once inside the worker pod at
 * cut-over, after the staging schemas are restored and the Admin has
 * signed in once:
 *
 *   bun .output/entrypoints/import-legacy.js [--admin-sub <sub>]
 *
 * Copies job-hunter's Roles, companies, levels, FX rates and Comp Points
 * and recruiter-responder's confirmed Recruiter Threads from the staging
 * schemas (src/server/legacy/import.server.ts). Idempotent; prints the rows
 * inserted per table.
 *
 * Env (env.server.ts): DATABASE_URL, DATABASE_PASSWORD_FILE.
 */
import {
	getLogger,
	installJsonConsole,
	setLogService,
} from "@viktorbarzin/log";
import { createSqlClient } from "@viktorbarzin/pg";
import { drizzle } from "drizzle-orm/bun-sql";

import { app } from "#/app.config";
import * as schema from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { pgSettings, serviceInfo } from "#/server/env.server";
import {
	findAdminSub,
	type ImportResult,
	importLegacy as runImport,
} from "#/server/legacy/import.server";

/** `--admin-sub <sub>` or `--admin-sub=<sub>`; null when absent. */
export function adminSubArg(argv: readonly string[]): string | null {
	for (const [i, arg] of argv.entries()) {
		if (arg.startsWith("--admin-sub=")) return arg.slice(12) || null;
		if (arg === "--admin-sub") return argv[i + 1] ?? null;
	}
	return null;
}

export async function importLegacy(
	db: Db,
	argv: readonly string[] = [],
	now: Date = new Date(),
): Promise<ImportResult> {
	const adminSub = adminSubArg(argv) ?? (await findAdminSub(db));
	return runImport(db, { adminSub, now });
}

if (import.meta.main) {
	setLogService({ ...serviceInfo(), name: `${app.slug}-import-legacy` });
	installJsonConsole();
	const log = getLogger(`${app.slug}.import-legacy`);
	const client = createSqlClient(pgSettings(), { max: 1 });
	const db: Db = drizzle({ client, schema });
	try {
		const result = await importLegacy(db, Bun.argv.slice(2));
		log.info("legacy import done", {
			inserted: result.inserted,
			...result.counts,
			skippedThreads: result.skippedThreads.length,
		});
		for (const skipped of result.skippedThreads)
			log.warning("legacy thread skipped", skipped);
	} catch (error) {
		log.exception("legacy import failed", error);
		process.exitCode = 1;
	} finally {
		await client.close();
	}
}
