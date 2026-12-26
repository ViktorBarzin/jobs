/**
 * A migrated throwaway database for `bun test` (TEST_DATABASE_URL, e.g. from
 * `devpg start --image postgres:18`), with a Drizzle handle typed like the
 * app's. Tests that need it run under `describe.skipIf(!testAdminUrl)`; a
 * run with skipped tests is not done (AGENTS.md).
 */
import { resolve } from "node:path";
import { migratedTestDatabase } from "@viktorbarzin/pg/testing";
import { drizzle } from "drizzle-orm/bun-sql";

import { app } from "#/app.config";
import * as schema from "../db/schema.server";
import type { Db } from "../db.server";
import { testDatabaseUrl } from "../env.server";

export const testAdminUrl = testDatabaseUrl();

export interface TestDb {
	db: Db;
	url: string;
	drop(): Promise<void>;
}

export async function createTestDb(prefix: string): Promise<TestDb> {
	if (!testAdminUrl) throw new Error("TEST_DATABASE_URL is not set");
	const database = await migratedTestDatabase({
		adminUrl: testAdminUrl,
		migrationsFolder: resolve(import.meta.dir, "../../../drizzle"),
		lockKey: app.migrationLockKey,
		prefix,
	});
	const client = new Bun.SQL(database.url, { max: 4 });
	const db: Db = drizzle({ client, schema });
	return {
		db,
		url: database.url,
		async drop() {
			await client.close();
			await database.drop();
		},
	};
}
