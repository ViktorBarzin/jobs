/**
 * Probe Topics on the Profile (`profile.probe-topics`) and the template
 * upgrade (`draft.template-upgrade`), on a real Postgres. The upgrade test
 * runs the real migrator: first the migrations before Probe Topics, then
 * Profiles as they stood, then the rest.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runMigrations } from "@viktorbarzin/pg";
import { createTestDatabase } from "@viktorbarzin/pg/testing";
import { z } from "zod";

import { app } from "#/app.config";
import {
	DEFAULT_PROBE_TEMPLATE,
	PREVIOUS_DEFAULT_PROBE_TEMPLATE,
} from "#/lib/probe-template";
import { DEFAULT_PROBE_TOPICS, probeTopicsInput } from "#/lib/probe-topics";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { getProbeTopics, validateProbeTopics } from "./probe-topics.server";
import { getOrCreateProfile } from "./profile.server";

const numbers = { currentPayGbp: 150_000, floorGbp: 200_000 };

describe("profile.probe-topics: own lines and the numbers guard", () => {
	test("profile.probe-topics: an own line with a money amount or a figure near current pay or the Floor is refused; plain lines pass", () => {
		const topics = probeTopicsInput.parse({
			ticked: ["team"],
			own: [
				"whether the team works in Rust",
				"is £5k for conferences usual?",
				"can it reach 198000 with bonus?",
				"a team of 12 engineers?",
				"I currently earn 152,000",
			],
		});
		expect(validateProbeTopics(topics, numbers)).toEqual({
			ok: false,
			refused: [1, 2, 4].map((index) => ({
				index,
				message: expect.stringContaining(`Own line ${index + 1}`),
			})),
		});
		const clean = probeTopicsInput.parse({
			ticked: [],
			own: ["whether the team works in Rust", "a team of 12 engineers?"],
		});
		expect(validateProbeTopics(clean, numbers)).toEqual({
			ok: true,
			topics: clean,
		});
	});
});

let database: TestDb;
beforeAll(async () => {
	if (!testAdminUrl) return;
	database = await createTestDb("probe_topics");
});
afterAll(async () => {
	await database?.drop();
});

describe.skipIf(!testAdminUrl)("profile.probe-topics: storage", () => {
	test("profile.probe-topics: a new User starts with pay band, level and location", async () => {
		await getOrCreateProfile(database.db, "fresh");
		expect(await getProbeTopics(database.db, "fresh")).toEqual(
			DEFAULT_PROBE_TOPICS,
		);
		expect(await getProbeTopics(database.db, "no-profile")).toEqual(
			DEFAULT_PROBE_TOPICS,
		);
	});
});

const DRIZZLE = resolve(import.meta.dir, "../../../drizzle");
const journal = z.looseObject({
	entries: z.array(z.looseObject({ tag: z.string() })),
});
const upgradedRows = z.array(
	z.object({
		user_sub: z.string(),
		probe_template: z.string(),
		probe_topics: z.unknown(),
	}),
);

/** A migrations folder holding only the migrations before `firstTag`. */
function migrationsBefore(firstTag: string): string {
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

describe.skipIf(!testAdminUrl)("draft.template-upgrade", () => {
	test("draft.template-upgrade: a template that is word for word the previous default becomes the new default; an edited one stays; every User gets the default Probe Topics", async () => {
		if (!testAdminUrl) return;
		const target = await createTestDatabase({
			adminUrl: testAdminUrl,
			prefix: "template_upgrade",
		});
		const client = new Bun.SQL(target.url, { max: 1 });
		const before = migrationsBefore("0005_probe_topics");
		try {
			await runMigrations(client, {
				migrationsFolder: before,
				lockKey: app.migrationLockKey,
			});
			const edited = PREVIOUS_DEFAULT_PROBE_TEMPLATE.replace(
				"Thanks,",
				"Cheers,",
			);
			await client`insert into profiles (user_sub, probe_template) values
				('copy', ${PREVIOUS_DEFAULT_PROBE_TEMPLATE}),
				('edited', ${edited})`;

			await runMigrations(client, {
				migrationsFolder: DRIZZLE,
				lockKey: app.migrationLockKey,
			});
			const rows = upgradedRows.parse(
				await client`select user_sub, probe_template, probe_topics from profiles order by user_sub`,
			);
			expect(rows).toEqual([
				{
					user_sub: "copy",
					probe_template: DEFAULT_PROBE_TEMPLATE,
					probe_topics: DEFAULT_PROBE_TOPICS,
				},
				{
					user_sub: "edited",
					probe_template: edited,
					probe_topics: DEFAULT_PROBE_TOPICS,
				},
			]);
		} finally {
			rmSync(before, { recursive: true, force: true });
			await client.close();
			await target.drop();
		}
	}, 60_000);
});
