/**
 * Test only: a migrations folder that stops before one migration, so a test
 * can load rows as they stood and then run the rest with the real migrator
 * (a data migration's test, e.g. `draft.template-upgrade`).
 */
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

/** The repo's migrations folder. */
export const DRIZZLE = resolve(import.meta.dir, "../../../drizzle");

const journal = z.looseObject({
	entries: z.array(z.looseObject({ tag: z.string() })),
});

/** A new temp folder holding only the migrations before `firstTag`; the caller removes it. */
export function migrationsBefore(firstTag: string): string {
	const full = journal.parse(
		JSON.parse(readFileSync(join(DRIZZLE, "meta/_journal.json"), "utf8")),
	);
	const cut = full.entries.findIndex((e) => e.tag === firstTag);
	if (cut < 0) throw new Error(`no migration ${firstTag}`);
	const dir = mkdtempSync(join(tmpdir(), "jobs-migrations-"));
	mkdirSync(join(dir, "meta"));
	const entries = full.entries.slice(0, cut);
	for (const entry of entries)
		copyFileSync(
			join(DRIZZLE, `${entry.tag}.sql`),
			join(dir, `${entry.tag}.sql`),
		);
	writeFileSync(
		join(dir, "meta/_journal.json"),
		JSON.stringify({ ...full, entries }),
	);
	return dir;
}
