/**
 * Quickstart Q15: the hand-made staging dump restored into a throwaway
 * database, the import run twice. The last Q15 sentence (a poll making no
 * Draft) spans the mail and drafts units and runs in the integration pass;
 * here `drafts_not_before` is asserted instead.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asc, eq, sql } from "drizzle-orm";

import {
	companies,
	compPoints,
	drafts,
	fxRates,
	jobSources,
	levels,
	mailboxes,
	recruiterThreads,
	roles,
	seenMessages,
	threadMessages,
} from "../db/schema.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { findAdminSub, type ImportResult, importLegacy } from "./import.server";

const ADMIN = "admin-sub";
const NOW = new Date("2027-01-05T09:00:00.000Z");
const OLD = new Date("2026-01-01T00:00:00.000Z");

async function restore(url: string): Promise<void> {
	const client = new Bun.SQL(url, { max: 1 });
	try {
		await client.unsafe(
			readFileSync(join(import.meta.dir, "__fixtures__", "legacy.sql"), "utf8"),
		);
	} finally {
		await client.close();
	}
}

describe.skipIf(!testAdminUrl)("legacy import (Q15)", () => {
	let t: TestDb;
	let first: ImportResult;
	let second: ImportResult;
	let connectedMe: string;

	beforeAll(async () => {
		t = await createTestDb("legacy_import");
		await restore(t.url);
		await t.db.execute(sql`
			insert into member_checks (sub, username, member, admin, source, checked_at)
			values (${ADMIN}, 'viktor', true, true, 'id_token', now()),
			       ('someone', 'someone', true, false, 'id_token', now())`);
		// The Admin connected me@ before the import; spam@ and Gmail are not connected.
		const [me] = await t.db
			.insert(mailboxes)
			.values({
				userSub: ADMIN,
				kind: "imap",
				address: "me@viktorbarzin.me",
				status: "connected",
				historyMonths: 0,
				historyState: "skipped",
				draftsNotBefore: OLD,
			})
			.returning({ id: mailboxes.id });
		connectedMe = me?.id ?? "";
		first = await importLegacy(t.db, { adminSub: ADMIN, now: NOW });
		second = await importLegacy(t.db, {
			adminSub: ADMIN,
			now: new Date("2027-01-06T09:00:00.000Z"),
		});
	});

	afterAll(async () => {
		await t?.drop();
	});

	test("migrate.job-hunter-data: the second run inserts 0 rows", () => {
		expect(first.counts).toEqual({
			companies: 3,
			roles: 5,
			levels: 0, // the 7 levels are seeded by migration; the import adds none
			fxRates: 10,
			compPoints: 3,
			mailboxes: 2,
			recruiterThreads: 2,
			threadMessages: 4,
			seenMessages: 4,
		});
		expect(second.inserted).toBe(0);
		expect(Object.values(second.counts).every((n) => n === 0)).toBe(true);
		expect(first.skippedThreads).toEqual([]);
	});

	test("migrate.job-hunter-data: companies keep legacy_id and the board from the list", async () => {
		const rows = await t.db
			.select({
				legacyId: companies.legacyId,
				slug: companies.slug,
				atsType: companies.atsType,
				atsId: companies.atsId,
			})
			.from(companies)
			.orderBy(asc(companies.legacyId));
		expect(rows).toEqual([
			{ legacyId: 11, slug: "monzo", atsType: "greenhouse", atsId: "monzo" },
			{ legacyId: 12, slug: "wise", atsType: null, atsId: null },
			{ legacyId: 13, slug: "revolut", atsType: null, atsId: null },
		]);
	});

	test("migrate.job-hunter-data: Roles keep dedup_key, fetched_at becomes first_seen_at", async () => {
		const rows = await t.db
			.select({
				externalId: roles.externalId,
				source: jobSources.slug,
				level: roles.level,
				dedupKey: roles.dedupKey,
				firstSeenAt: roles.firstSeenAt,
				payMin: roles.payMin,
				payCurrency: roles.payCurrency,
				locationBucket: roles.locationBucket,
			})
			.from(roles)
			.innerJoin(jobSources, eq(jobSources.id, roles.jobSourceId))
			.orderBy(asc(roles.externalId));
		expect(rows).toHaveLength(5);
		const byId = new Map(rows.map((row) => [row.externalId, row]));
		expect(byId.get("4001")).toMatchObject({
			source: "greenhouse",
			level: "senior",
			dedupKey: "a1b2c3d4e5f60718",
			firstSeenAt: new Date("2026-11-03T04:00:00.000Z"),
			payMin: 95000,
			payCurrency: "GBP",
			locationBucket: "london",
		});
		// `cdio` is the changedetection Job Source.
		expect(byId.get("9f1e2d3c4b5a6978")?.source).toBe("changedetection");
		// No legacy level: the level mapper reads the title.
		expect(byId.get("3998877")?.level).toBe("staff");
	});

	test("migrate.job-hunter-data: the 7 levels and every FX row", async () => {
		expect(await t.db.$count(levels)).toBe(7);
		expect(await t.db.$count(fxRates)).toBe(10);
		const [usd] = await t.db
			.select({ rate: fxRates.gbpRate })
			.from(fxRates)
			.where(
				sql`${fxRates.date} = '2026-11-02' and ${fxRates.currency} = 'USD'`,
			);
		expect(usd?.rate).toBe(0.7912);
	});

	test("migrate.job-hunter-data: levels.fyi collapsed to the newest row per company, family and level; no self row", async () => {
		const rows = await t.db
			.select({
				key: compPoints.externalKey,
				level: compPoints.level,
				total: compPoints.totalMax,
				currency: compPoints.currency,
				observedOn: compPoints.observedOn,
				lastSeenOn: compPoints.lastSeenOn,
				origin: compPoints.origin,
			})
			.from(compPoints)
			.orderBy(asc(compPoints.externalKey));
		expect(rows).toEqual([
			{
				key: "monzo:software-engineer:l3",
				level: "mid",
				total: 82000,
				currency: "GBP",
				observedOn: "2026-10-04",
				lastSeenOn: "2026-11-08",
				origin: "job_source",
			},
			{
				key: "monzo:software-engineer:l4",
				level: "senior",
				total: 115000,
				currency: "GBP",
				observedOn: "2026-10-04",
				lastSeenOn: "2026-11-08",
				origin: "job_source",
			},
			{
				key: "wise:software-engineer:l5",
				level: "staff",
				total: 150000,
				currency: "GBP",
				observedOn: "2026-11-08",
				lastSeenOn: "2026-11-08",
				origin: "job_source",
			},
		]);
		// The `self` row was 175,000 at Wise; nothing holds it.
		const self = rows.filter((row) => row.total === 175000);
		expect(self).toEqual([]);
	});

	test("migrate.recruiter-threads: 2 Recruiter Threads in history with fields from the newest recruiter verdict; the non-recruiter thread is absent", async () => {
		const rows = await t.db
			.select({
				subject: recruiterThreads.subject,
				address: mailboxes.address,
				userSub: recruiterThreads.userSub,
				state: recruiterThreads.state,
				origin: recruiterThreads.origin,
				recruiterName: recruiterThreads.recruiterName,
				recruiterEmail: recruiterThreads.recruiterEmail,
				recruiterKind: recruiterThreads.recruiterKind,
				companyName: recruiterThreads.companyName,
				companyId: recruiterThreads.companyId,
				roleTitle: recruiterThreads.roleTitle,
				level: recruiterThreads.level,
				location: recruiterThreads.location,
				locationBucket: recruiterThreads.locationBucket,
				remotePolicy: recruiterThreads.remotePolicy,
				stack: recruiterThreads.stack,
				statedPay: recruiterThreads.statedPay,
				summary: recruiterThreads.summary,
				lastAt: recruiterThreads.lastRecruiterMessageAt,
			})
			.from(recruiterThreads)
			.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
			.orderBy(asc(recruiterThreads.subject));
		const [monzo] = await t.db
			.select({ id: companies.id })
			.from(companies)
			.where(eq(companies.slug, "monzo"));
		const [revolut] = await t.db
			.select({ id: companies.id })
			.from(companies)
			.where(eq(companies.slug, "revolut"));
		expect(rows).toEqual([
			{
				subject: "Senior Platform role at Monzo",
				address: "me@viktorbarzin.me",
				userSub: ADMIN,
				state: "history",
				origin: "migrated",
				recruiterName: "Jane Doe",
				recruiterEmail: "jane.doe@hays.example",
				recruiterKind: "agency",
				companyName: "Monzo",
				companyId: monzo?.id ?? -1,
				roleTitle: "Senior Platform Engineer",
				level: "senior",
				location: "London, hybrid",
				locationBucket: "london",
				remotePolicy: "hybrid",
				stack: ["Go", "Kubernetes"],
				statedPay: {
					currency: null,
					base: null,
					bonus: null,
					equity: null,
					total: null,
					text: "120-140k base plus bonus",
				},
				summary:
					"Hays recruiting a Senior Platform Engineer for Monzo, 120-140k.",
				lastAt: new Date("2026-07-03T10:00:00.000Z"),
			},
			{
				subject: "Staff engineer, Revolut",
				address: "vbarzin@gmail.com",
				userSub: ADMIN,
				state: "history",
				origin: "migrated",
				recruiterName: "Sam Lee",
				recruiterEmail: "sam@revolut.example",
				recruiterKind: "in_house",
				companyName: "Revolut",
				companyId: revolut?.id ?? -1,
				roleTitle: "Staff Engineer",
				level: "staff",
				location: null,
				locationBucket: null,
				remotePolicy: null,
				stack: ["Python", "Kotlin"],
				statedPay: null,
				summary: "Revolut in-house recruiter for a Staff Engineer.",
				lastAt: new Date("2026-05-10T09:00:00.000Z"),
			},
		]);
	});

	test("migrate.recruiter-threads: messages in and out are kept, no Drafts", async () => {
		const rows = await t.db
			.select({
				id: threadMessages.rfc822MessageId,
				direction: threadMessages.direction,
				at: threadMessages.at,
			})
			.from(threadMessages)
			.orderBy(asc(threadMessages.at));
		expect(rows.map((row) => [row.id, row.direction])).toEqual([
			["legacy-2@revolut.example", "in"],
			["legacy-1@hays.example", "in"],
			["reply-1@viktorbarzin.me", "out"],
			["legacy-1b@hays.example", "in"],
		]);
		expect(await t.db.$count(drafts)).toBe(0);
	});

	test("migrate.recruiter-threads: a legacy body keeps only its text part, not the HTML copy mail-parser joined after --- mail_boundary ---", async () => {
		const [row] = await t.db
			.select({ body: threadMessages.bodyText })
			.from(threadMessages)
			.where(eq(threadMessages.rfc822MessageId, "legacy-2@revolut.example"));
		expect(row?.body).toBe(
			"Hello, we are looking for a Staff Engineer in our London office.",
		);
	});

	test("migrate.recruiter-threads: a re-run rewrites a body imported with the HTML copy", async () => {
		await t.db
			.update(threadMessages)
			.set({
				bodyText: "Hello\n--- mail_boundary ---\n<html><p>Hello</p></html>",
			})
			.where(eq(threadMessages.rfc822MessageId, "legacy-2@revolut.example"));
		await importLegacy(t.db, {
			adminSub: ADMIN,
			now: new Date("2027-01-07T09:00:00.000Z"),
		});
		const [row] = await t.db
			.select({ body: threadMessages.bodyText })
			.from(threadMessages)
			.where(eq(threadMessages.rfc822MessageId, "legacy-2@revolut.example"));
		expect(row?.body).toBe(
			"Hello, we are looking for a Staff Engineer in our London office.",
		);
	});

	test("migrate.recruiter-threads: every message id of those threads is in seen_messages", async () => {
		const rows = await t.db
			.select({ address: mailboxes.address, key: seenMessages.messageKey })
			.from(seenMessages)
			.innerJoin(mailboxes, eq(mailboxes.id, seenMessages.mailboxId));
		rows.sort((a, b) => (a.key < b.key ? -1 : 1));
		expect(rows).toEqual([
			{ address: "me@viktorbarzin.me", key: "legacy-1@hays.example" },
			{ address: "me@viktorbarzin.me", key: "legacy-1b@hays.example" },
			{ address: "vbarzin@gmail.com", key: "legacy-2@revolut.example" },
			{ address: "me@viktorbarzin.me", key: "reply-1@viktorbarzin.me" },
		]);
	});

	test("migrate.no-admin-backlog: mailboxes created disconnected for addresses the Admin has not connected; drafts_not_before = the import time", async () => {
		const rows = await t.db
			.select({
				id: mailboxes.id,
				userSub: mailboxes.userSub,
				address: mailboxes.address,
				kind: mailboxes.kind,
				status: mailboxes.status,
				secret: mailboxes.secret,
				historyState: mailboxes.historyState,
				draftsNotBefore: mailboxes.draftsNotBefore,
			})
			.from(mailboxes)
			.orderBy(asc(mailboxes.address));
		expect(rows).toEqual([
			{
				id: connectedMe,
				userSub: ADMIN,
				address: "me@viktorbarzin.me",
				kind: "imap",
				status: "connected",
				secret: null,
				historyState: "skipped",
				draftsNotBefore: NOW,
			},
			{
				id: expect.any(String),
				userSub: ADMIN,
				address: "spam@viktorbarzin.me",
				kind: "imap",
				status: "disconnected",
				secret: null,
				historyState: "skipped",
				draftsNotBefore: NOW,
			},
			{
				id: expect.any(String),
				userSub: ADMIN,
				address: "vbarzin@gmail.com",
				kind: "gmail",
				status: "disconnected",
				secret: null,
				historyState: "skipped",
				draftsNotBefore: NOW,
			},
		]);
	});

	test("findAdminSub: the one member_checks row with admin set", async () => {
		expect(await findAdminSub(t.db)).toBe(ADMIN);
	});
});
