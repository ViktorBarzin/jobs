/**
 * A migrated throwaway database for `bun test` (TEST_DATABASE_URL, e.g. from
 * `devpg start --image postgres:18`), with a Drizzle handle typed like the
 * app's. Tests that need it run under `describe.skipIf(!testAdminUrl)`; a
 * run with skipped tests is not done (AGENTS.md).
 *
 * The migrations load about 4 MB of Places (migration 0010), seconds on a
 * busy machine, so they run once into a template database named by a hash
 * of the migrations folder, and each test database is a copy of it
 * (`create database ... template`), which takes a fraction of that. A new
 * template drops the older `jobs_tpl_*` ones on the same server, except one
 * that another run (another checkout) is copying from at that moment.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runMigrations } from "@viktorbarzin/pg";
import { drizzle } from "drizzle-orm/bun-sql";
import { z } from "zod";

import { app } from "#/app.config";
import * as schema from "../db/schema.server";
import type { Db } from "../db.server";
import { testDatabaseUrl } from "../env.server";

export const testAdminUrl = testDatabaseUrl();

const MIGRATIONS = resolve(import.meta.dir, "../../../drizzle");
const TEMPLATE_PREFIX = "jobs_tpl_";
/** Serialises template creation across test processes on one server. */
const TEMPLATE_LOCK = 7_420_311;

export interface TestDb {
	db: Db;
	url: string;
	drop(): Promise<void>;
}

function withDatabase(adminUrl: string, name: string): string {
	const url = new URL(adminUrl);
	url.pathname = `/${name}`;
	return url.toString();
}

function migrationsHash(): string {
	const hash = createHash("sha256");
	for (const dir of [MIGRATIONS, join(MIGRATIONS, "meta")])
		for (const file of readdirSync(dir).sort())
			if (file.endsWith(".sql") || file === "_journal.json")
				hash.update(file).update(readFileSync(join(dir, file)));
	return hash.digest("hex").slice(0, 16);
}

const names = z.array(z.object({ datname: z.string() }));
const pgError = z.object({ errno: z.string() });
/** "database is being accessed by other users". */
const OBJECT_IN_USE = "55006";

async function dropUnlessInUse(admin: Bun.SQL, name: string): Promise<void> {
	try {
		await admin.unsafe(`drop database if exists ${name}`);
	} catch (err) {
		const parsed = pgError.safeParse(err);
		if (!parsed.success || parsed.data.errno !== OBJECT_IN_USE) throw err;
	}
}

async function createTemplate(adminUrl: string): Promise<string> {
	const name = `${TEMPLATE_PREFIX}${migrationsHash()}`;
	const admin = new Bun.SQL({ url: adminUrl, max: 1 });
	try {
		await admin`select pg_advisory_lock(${TEMPLATE_LOCK})`;
		try {
			const found = names.parse(
				await admin`select datname from pg_database where datname = ${name}`,
			);
			if (found.length > 0) return name;
			const building = `${name}_${crypto.randomUUID().replaceAll("-", "")}`;
			await admin.unsafe(`create database ${building}`);
			const migrator = new Bun.SQL({
				url: withDatabase(adminUrl, building),
				max: 1,
			});
			try {
				await runMigrations(migrator, {
					migrationsFolder: MIGRATIONS,
					lockKey: app.migrationLockKey,
				});
			} finally {
				await migrator.close();
			}
			await admin.unsafe(`alter database ${building} rename to ${name}`);
			const stale = names.parse(
				await admin`select datname from pg_database
					where datname like ${`${TEMPLATE_PREFIX}%`} and datname <> ${name}`,
			);
			for (const old of stale) await dropUnlessInUse(admin, old.datname);
			return name;
		} finally {
			await admin`select pg_advisory_unlock(${TEMPLATE_LOCK})`;
		}
	} finally {
		await admin.close();
	}
}

/**
 * Built while the test files load, before any hook runs: the first build
 * takes longer than bun's 5 s hook timeout, and no test file's `beforeAll`
 * should pay for it.
 */
const template = testAdminUrl ? await createTemplate(testAdminUrl) : null;

export async function createTestDb(prefix: string): Promise<TestDb> {
	if (!testAdminUrl || !template)
		throw new Error("TEST_DATABASE_URL is not set");
	if (!/^[a-z][a-z0-9_]*$/.test(prefix))
		throw new Error("prefix must be lowercase letters, digits and _");
	const adminUrl = testAdminUrl;
	const from = template;
	const name = `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
	const admin = new Bun.SQL({ url: adminUrl, max: 1 });
	try {
		await admin.unsafe(`create database ${name} template ${from}`);
	} finally {
		await admin.close();
	}
	const url = withDatabase(adminUrl, name);
	const client = new Bun.SQL(url, { max: 4 });
	const db: Db = drizzle({ client, schema });
	return {
		db,
		url,
		async drop() {
			await client.close();
			const cleanup = new Bun.SQL({ url: adminUrl, max: 1 });
			try {
				await cleanup.unsafe(`drop database if exists ${name} with (force)`);
			} finally {
				await cleanup.close();
			}
		},
	};
}
