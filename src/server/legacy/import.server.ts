/**
 * The one-off legacy import (research R8, `migrate.*`): copies job-hunter's
 * companies, Roles, levels, FX rates and levels.fyi Comp Points, and
 * recruiter-responder's confirmed Recruiter Threads, from the staging
 * schemas `job_hunter` and `recruiter_responder` (restored from a dump into
 * this database) into Jobs's tables.
 *
 * Idempotent: every insert skips rows that are already there (a re-run only
 * rewrites legacy message bodies that changed), so a second
 * run inserts 0 rows. One transaction under an advisory lock, so a crash
 * leaves nothing half done and two runs never interleave.
 */
import { and, eq, inArray, ne, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import { LEVEL_SLUGS, mapLevel } from "#/lib/levels";
import { inboxKeys, jobsKeys, mailboxKeys, marketKeys } from "#/lib/query-keys";
import { companySlug } from "../companies.server";
import {
	companies,
	mailboxes,
	recruiterThreads,
	seenMessages,
	threadMessages,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { publishShared, publishToUser } from "../publish.server";
import { BOARD_COMPANIES } from "./board-companies";
import {
	ADMIN_MAILBOXES,
	addressForSource,
	isRecruiterVerdict,
	threadFields,
} from "./verdict";

/** Rows inserted per target table. */
export interface ImportCounts {
	companies: number;
	roles: number;
	levels: number;
	fxRates: number;
	compPoints: number;
	mailboxes: number;
	recruiterThreads: number;
	threadMessages: number;
	seenMessages: number;
}

export interface ImportResult {
	/** Every row inserted, all tables. */
	inserted: number;
	counts: ImportCounts;
	/** Legacy recruiter threads left out, with why (unknown mailbox source, no messages). */
	skippedThreads: { legacyId: number; reason: string }[];
}

export interface ImportOptions {
	/** The Admin's `sub`; the migrated threads and mailboxes are theirs. */
	adminSub: string;
	/** Launch time: `drafts_not_before` on the Admin's mailboxes. */
	now: Date;
}

const LOCK_KEY = "jobs:import-legacy";
const LEVELS_SQL = sql.raw(LEVEL_SLUGS.map((slug) => `'${slug}'`).join(", "));
const MAX_MESSAGE_KEY = 512;

const countRow = z.array(z.object({ n: z.coerce.number() })).length(1);

/** `with ins as (insert … returning 1) select count(*)`: the rows one statement inserted. */
async function countInserted(tx: Tx, insert: SQL): Promise<number> {
	const rows = await tx.execute(
		sql`with ins as (${insert} returning 1) select count(*)::int as n from ins`,
	);
	return countRow.parse(rows)[0]?.n ?? 0;
}

async function importCompanies(tx: Tx): Promise<number> {
	const boards = JSON.stringify(
		BOARD_COMPANIES.map((b) => ({
			slug: b.slug,
			ats_type: b.atsType,
			ats_id: b.atsId,
		})),
	);
	const inserted = await countInserted(
		tx,
		sql`insert into companies (legacy_id, slug, display_name, ats_type, ats_id, created_at)
			select c.id, left(c.slug, 200), c.display_name,
			       coalesce(b.ats_type, case when c.ats_type in ('greenhouse', 'lever', 'ashby') and c.ats_id is not null then c.ats_type end),
			       coalesce(b.ats_id, case when c.ats_type in ('greenhouse', 'lever', 'ashby') then c.ats_id end),
			       c.created_at
			from job_hunter.companies c
			left join jsonb_to_recordset(${boards}::text::jsonb) as b(slug text, ats_type text, ats_id text)
			  on b.slug = c.slug
			order by c.id
			on conflict do nothing`,
	);
	// A company that already existed under the same slug (added by a User,
	// or by an earlier partial run) takes the legacy id, so its Roles map.
	await tx.execute(sql`
		update companies set legacy_id = c.id
		from job_hunter.companies c
		where companies.slug = c.slug
		  and companies.legacy_id is null
		  and not exists (select 1 from companies x where x.legacy_id = c.id)`);
	return inserted;
}

const unmappedRole = z.array(
	z.object({ id: z.coerce.number(), title: z.string() }),
);

async function importRoles(tx: Tx): Promise<number> {
	// Roles whose legacy level is missing or not canonical get the level
	// mapper's answer for their title, as job-hunter's backfill did.
	const unmapped = unmappedRole.parse(
		await tx.execute(sql`
			select id, title from job_hunter.roles
			where inferred_level is null or inferred_level not in (${LEVELS_SQL})`),
	);
	const mapped = JSON.stringify(
		unmapped.map((role) => ({ id: role.id, level: mapLevel(role.title).slug })),
	);
	return countInserted(
		tx,
		sql`insert into roles (company_id, job_source_id, external_id, title, location,
			                   location_bucket, remote_policy, level, posted_at, apply_url,
			                   description, pay_min, pay_max, pay_currency, dedup_key,
			                   first_seen_at, last_seen_at)
			select c.id, s.id, left(r.external_id, 200), r.title, coalesce(r.location, ''),
			       left(r.primary_location, 32),
			       case when r.remote_policy in ('remote', 'hybrid', 'onsite') then r.remote_policy end,
			       coalesce(m.level, r.inferred_level),
			       r.posted_at, coalesce(r.apply_url, ''), r.description,
			       r.parsed_base_gbp, r.parsed_base_gbp,
			       case when r.parsed_base_gbp is not null then 'GBP' end,
			       left(r.dedup_key, 16), r.fetched_at, r.fetched_at
			from job_hunter.roles r
			join companies c on c.legacy_id = r.company_id
			join job_sources s on s.slug = case r.source when 'cdio' then 'changedetection' else r.source end
			left join jsonb_to_recordset(${mapped}::text::jsonb) as m(id int, level text) on m.id = r.id
			order by r.id
			on conflict do nothing`,
	);
}

function importLevels(tx: Tx): Promise<number> {
	return countInserted(
		tx,
		sql`insert into levels (slug, display_name, rank)
			select slug, display_name, rank from job_hunter.levels
			where company_id is null and slug in (${LEVELS_SQL})
			on conflict do nothing`,
	);
}

function importFxRates(tx: Tx): Promise<number> {
	return countInserted(
		tx,
		sql`insert into fx_rates (date, currency, gbp_rate)
			select date, upper(currency), gbp_rate from job_hunter.fx_rates
			where length(currency) = 3
			on conflict do nothing`,
	);
}

/**
 * levels.fyi Comp Points, collapsed to the newest row per company, family
 * and level label: the legacy hash held the month, so it kept one row per
 * month. The legacy figures are GBP already, so they are stored as GBP.
 * `self` rows (the Admin's own pay) are not pooled.
 */
function importCompPoints(tx: Tx): Promise<number> {
	return countInserted(
		tx,
		sql`insert into comp_points (origin, job_source_id, external_key, company_id, level,
			                         location_bucket, currency, base_min, base_max, bonus_min,
			                         bonus_max, equity_min, equity_max, total_min, total_max,
			                         observed_on, last_seen_on)
			select 'job_source', s.id, left(p.key, 300), c.id,
			       case when l.slug in (${LEVELS_SQL}) then l.slug end,
			       left(coalesce(p.location_bucket, 'unspecified'), 32), 'GBP',
			       p.base_gbp, p.base_gbp, p.bonus_gbp, p.bonus_gbp,
			       p.rsu_annual_gbp, p.rsu_annual_gbp, p.total_gbp, p.total_gbp,
			       p.first_on, p.on_date
			from (
				select distinct on (k.key) k.*,
				       min(k.on_date) over (partition by k.key) as first_on
				from (
					select cp.*,
					       coalesce(cp.effective_date, cp.fetched_at::date) as on_date,
					       coalesce(cp.external_id,
					                jc.slug || ':' || coalesce(cp.raw_payload->>'family', '')
					                || ':' || lower(coalesce(cp.raw_payload->>'level_label', ''))) as key
					from job_hunter.comp_points cp
					join job_hunter.companies jc on jc.id = cp.company_id
					where cp.source = 'levels_fyi'
					  and coalesce(cp.total_gbp, cp.base_gbp) is not null
				) k
				order by k.key, k.on_date desc, k.fetched_at desc, k.id desc
			) p
			join companies c on c.legacy_id = p.company_id
			join job_sources s on s.slug = 'levels_fyi'
			left join job_hunter.levels l on l.id = p.level_id
			on conflict do nothing`,
	);
}

/**
 * The Admin's three mailboxes: created `disconnected`, with no
 * credentials and the History Scan skipped, when the Admin has not
 * connected that address yet. Every one gets `drafts_not_before` = launch
 * time on the first run (`migrate.no-admin-backlog`); a re-run leaves it.
 */
async function ensureAdminMailboxes(
	tx: Tx,
	{ adminSub, now }: ImportOptions,
	firstRun: boolean,
): Promise<{ created: number; byAddress: Map<string, string> }> {
	const created = await tx
		.insert(mailboxes)
		.values(
			ADMIN_MAILBOXES.map((box) => ({
				userSub: adminSub,
				kind: box.kind,
				address: box.address,
				status: "disconnected" as const,
				historyMonths: 0,
				historyState: "skipped" as const,
				draftsNotBefore: now,
			})),
		)
		.onConflictDoNothing({ target: [mailboxes.userSub, mailboxes.address] })
		.returning({ id: mailboxes.id });
	const addresses = ADMIN_MAILBOXES.map((box) => box.address);
	if (firstRun)
		await tx
			.update(mailboxes)
			.set({ draftsNotBefore: now })
			.where(
				and(
					eq(mailboxes.userSub, adminSub),
					inArray(mailboxes.address, addresses),
					sql`${mailboxes.draftsNotBefore} < ${now}`,
				),
			);
	const rows = await tx
		.select({ id: mailboxes.id, address: mailboxes.address })
		.from(mailboxes)
		.where(
			and(
				eq(mailboxes.userSub, adminSub),
				inArray(mailboxes.address, addresses),
			),
		);
	return {
		created: created.length,
		byAddress: new Map(rows.map((row) => [row.address, row.id])),
	};
}

const legacyThread = z.object({
	id: z.coerce.number(),
	subject: z.string().nullable(),
	mailbox_source: z.string(),
	last_activity_at: z.coerce.date(),
	contact_email: z.string(),
	contact_name: z.string().nullable(),
});

const legacyMessage = z.object({
	thread_id: z.coerce.number(),
	direction: z.string(),
	message_id: z.string(),
	in_reply_to: z.string().nullable(),
	references: z.string().nullable(),
	from_addr: z.string(),
	from_name: z.string().nullable(),
	to_addrs: z.string(),
	subject: z.string().nullable(),
	body_text: z.string().nullable(),
	body_html: z.string().nullable(),
	at: z.coerce.date(),
});
type LegacyMessage = z.infer<typeof legacyMessage>;

/** Tags dropped and entities of the common kind decoded; HTML is never stored. */
function htmlToText(html: string): string {
	return html
		.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
		.replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * recruiter-responder stored Python mail-parser's `mail.body`, which joins
 * every text part (text/plain, then text/html) with this line. Only the
 * first part is the message as text.
 */
const MAIL_PARSER_BOUNDARY = /\n?--- mail_boundary ---\n?/;
const LOOKS_HTML = /^\s*</;

function bodyOf(message: LegacyMessage): string {
	if (message.body_text) {
		const first = message.body_text.split(MAIL_PARSER_BOUNDARY)[0] ?? "";
		return LOOKS_HTML.test(first) ? htmlToText(first) : first.trim();
	}
	return message.body_html ? htmlToText(message.body_html) : "";
}

const messageKey = (id: string) =>
	id.replace(/^<|>$/g, "").trim().slice(0, MAX_MESSAGE_KEY);

/**
 * Threads with at least one `is_recruiter` verdict become Recruiter Threads
 * in state `history`, origin `migrated`, with fields from the newest
 * recruiter verdict, all their messages, and every message id in
 * `seen_messages`. No Drafts.
 */
async function importThreads(
	tx: Tx,
	adminSub: string,
	byAddress: Map<string, string>,
): Promise<{
	threads: number;
	messages: number;
	seen: number;
	skipped: ImportResult["skippedThreads"];
}> {
	const verdicts = await tx.execute(sql`
		select distinct on (t.thread_id) t.thread_id, t.verdict
		from recruiter_responder.triage_logs t
		where t.thread_id is not null
		  and (t.verdict->'is_recruiter' = 'true'::jsonb or t.verdict->>'is_recruiter' = 'true')
		order by t.thread_id, t.at desc, t.id desc`);
	const newest = new Map<number, unknown>();
	for (const row of z
		.array(z.object({ thread_id: z.coerce.number(), verdict: z.unknown() }))
		.parse(verdicts))
		if (isRecruiterVerdict(row.verdict)) newest.set(row.thread_id, row.verdict);
	const ids = [...newest.keys()];
	if (ids.length === 0)
		return { threads: 0, messages: 0, seen: 0, skipped: [] };
	const idList = JSON.stringify(ids);

	const threads = z.array(legacyThread).parse(
		await tx.execute(sql`
			select t.id, t.subject, t.mailbox_source, t.last_activity_at,
			       c.email as contact_email, c.name as contact_name
			from recruiter_responder.threads t
			join recruiter_responder.contacts c on c.id = t.contact_id
			where t.id in (select value::int from jsonb_array_elements_text(${idList}::text::jsonb))
			order by t.id`),
	);
	const messages = z.array(legacyMessage).parse(
		await tx.execute(sql`
			select m.thread_id, m.direction, m.message_id, m.in_reply_to, m."references",
			       m.from_addr, m.from_name, m.to_addrs, m.subject, m.body_text, m.body_html,
			       coalesce(m.sent_at, m.received_at) as at
			from recruiter_responder.messages m
			where m.thread_id in (select value::int from jsonb_array_elements_text(${idList}::text::jsonb))
			order by m.thread_id, coalesce(m.sent_at, m.received_at), m.id`),
	);
	const byThread = new Map<number, LegacyMessage[]>();
	for (const message of messages) {
		const list = byThread.get(message.thread_id) ?? [];
		list.push(message);
		byThread.set(message.thread_id, list);
	}

	const companyRows = await tx
		.select({ id: companies.id, slug: companies.slug })
		.from(companies);
	const companyBySlug = new Map(companyRows.map((row) => [row.slug, row.id]));

	let threadCount = 0;
	let messageCount = 0;
	let seenCount = 0;
	const skipped: ImportResult["skippedThreads"] = [];
	for (const thread of threads) {
		const address = addressForSource(thread.mailbox_source);
		const mailboxId = address ? byAddress.get(address) : undefined;
		if (!mailboxId) {
			skipped.push({
				legacyId: thread.id,
				reason: `unknown mailbox_source ${thread.mailbox_source}`,
			});
			continue;
		}
		const own = byThread.get(thread.id) ?? [];
		if (own.length === 0) {
			skipped.push({ legacyId: thread.id, reason: "no messages" });
			continue;
		}
		const keys = own.map((m) => messageKey(m.message_id));

		const [already] = await tx
			.select({ id: recruiterThreads.id })
			.from(recruiterThreads)
			.innerJoin(
				threadMessages,
				eq(threadMessages.threadId, recruiterThreads.id),
			)
			.where(
				and(
					eq(recruiterThreads.mailboxId, mailboxId),
					eq(recruiterThreads.origin, "migrated"),
					inArray(threadMessages.rfc822MessageId, keys),
				),
			)
			.limit(1);

		if (already) {
			// A re-run rewrites bodies an earlier import stored with the HTML copy.
			for (const m of own)
				await tx
					.update(threadMessages)
					.set({ bodyText: bodyOf(m) })
					.where(
						and(
							eq(threadMessages.threadId, already.id),
							eq(threadMessages.rfc822MessageId, messageKey(m.message_id)),
							ne(threadMessages.bodyText, bodyOf(m)),
						),
					);
		} else {
			const fields = threadFields(newest.get(thread.id));
			const incoming = own.filter((m) => m.direction === "in");
			const firstIn = incoming[0];
			const lastIn = incoming.at(-1);
			const companyKey = fields.companyName
				? companySlug(fields.companyName)
				: "";
			const [created] = await tx
				.insert(recruiterThreads)
				.values({
					userSub: adminSub,
					mailboxId,
					subject: thread.subject ?? own[0]?.subject ?? "",
					recruiterName:
						fields.recruiterName ??
						thread.contact_name ??
						firstIn?.from_name ??
						"",
					recruiterEmail: thread.contact_email.toLowerCase().slice(0, 320),
					recruiterKind: fields.recruiterKind,
					companyName: fields.companyName,
					companyId: companyBySlug.get(companyKey) ?? null,
					roleTitle: fields.roleTitle,
					level: fields.level,
					location: fields.location,
					locationBucket: fields.locationBucket?.slice(0, 32) ?? null,
					remotePolicy: fields.remotePolicy,
					stack: fields.stack,
					statedPay: fields.statedPay,
					summary: fields.summary,
					state: "history",
					origin: "migrated",
					lastRecruiterMessageAt: lastIn?.at ?? thread.last_activity_at,
					extractStatus: "ok",
				})
				.returning({ id: recruiterThreads.id });
			if (!created) throw new Error(`thread ${thread.id} was not inserted`);
			threadCount += 1;
			const inserted = await tx
				.insert(threadMessages)
				.values(
					own.map((m) => ({
						threadId: created.id,
						direction:
							m.direction === "out" ? ("out" as const) : ("in" as const),
						rfc822MessageId: messageKey(m.message_id),
						inReplyTo: m.in_reply_to,
						references: m.references,
						fromAddr: m.from_addr.toLowerCase(),
						fromName: m.from_name ?? "",
						toAddrs: m.to_addrs,
						subject: m.subject ?? "",
						bodyText: bodyOf(m),
						at: m.at,
					})),
				)
				.onConflictDoNothing()
				.returning({ id: threadMessages.id });
			messageCount += inserted.length;
		}

		const seen = await tx
			.insert(seenMessages)
			.values(keys.map((key) => ({ mailboxId, messageKey: key })))
			.onConflictDoNothing()
			.returning({ key: seenMessages.messageKey });
		seenCount += seen.length;
	}
	return {
		threads: threadCount,
		messages: messageCount,
		seen: seenCount,
		skipped,
	};
}

/** Whether an earlier run already committed: it left legacy ids or migrated threads. */
async function importedBefore(tx: Tx, adminSub: string): Promise<boolean> {
	const rows = z.array(z.object({ done: z.boolean() })).parse(
		await tx.execute(sql`
				select exists (select 1 from companies where legacy_id is not null)
				    or exists (select 1 from recruiter_threads
				               where origin = 'migrated' and user_sub = ${adminSub}) as done`),
	);
	return rows[0]?.done ?? false;
}

export async function importLegacy(
	db: Db,
	options: ImportOptions,
): Promise<ImportResult> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`);
		const firstRun = !(await importedBefore(tx, options.adminSub));
		const counts: ImportCounts = {
			companies: await importCompanies(tx),
			roles: 0,
			levels: await importLevels(tx),
			fxRates: await importFxRates(tx),
			compPoints: 0,
			mailboxes: 0,
			recruiterThreads: 0,
			threadMessages: 0,
			seenMessages: 0,
		};
		counts.roles = await importRoles(tx);
		counts.compPoints = await importCompPoints(tx);
		const boxes = await ensureAdminMailboxes(tx, options, firstRun);
		counts.mailboxes = boxes.created;
		const threads = await importThreads(tx, options.adminSub, boxes.byAddress);
		counts.recruiterThreads = threads.threads;
		counts.threadMessages = threads.messages;
		counts.seenMessages = threads.seen;

		const inserted = Object.values(counts).reduce((sum, n) => sum + n, 0);
		if (inserted > 0) {
			await publishShared(tx, [jobsKeys.all, marketKeys.all]);
			await publishToUser(tx, options.adminSub, [
				mailboxKeys.all,
				inboxKeys.all,
			]);
		}
		return { inserted, counts, skippedThreads: threads.skipped };
	});
}

const adminRow = z.array(z.object({ sub: z.string() }));

/**
 * The Admin's `sub` for the import: the one `member_checks` row with
 * `admin` set, so the Admin must have signed in once. Throws when there is
 * none or more than one; pass `--admin-sub` to the entrypoint then.
 */
export async function findAdminSub(db: Db): Promise<string> {
	const rows = adminRow.parse(
		await db.execute(sql`select sub from member_checks where admin = true`),
	);
	const [only] = rows;
	if (!only || rows.length > 1)
		throw new Error(
			rows.length === 0
				? "no Admin has signed in yet: sign in once, or pass --admin-sub"
				: "more than one admin in member_checks: pass --admin-sub",
		);
	return only.sub;
}
