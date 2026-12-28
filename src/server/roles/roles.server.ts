/**
 * The shared Roles catalogue (`jobs.shared-catalogue`) as one User sees it:
 * one row per `dedup_key` (`jobs.dedupe`: the row with pay, then the
 * earliest seen), filtered and ranked by their Profile
 * (`jobs.rank-by-profile`, data-model.md "Ranking"): Roles in their target
 * Places (`jobs.place-match`), then level distance, stack overlap, newest
 * first.
 * Roles hold no User's data, so every User reads the same rows.
 */
import {
	and,
	asc,
	desc,
	eq,
	gt,
	ilike,
	inArray,
	isNotNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";

import { isLevelSlug, levelRank } from "#/lib/levels";
import { adminKeys, jobsKeys } from "#/lib/query-keys";
import { findOrCreateCompany } from "../companies.server";
import {
	type AtsType,
	companies,
	type JobSourceSlug,
	jobSourceRuns,
	jobSources,
	levels,
	profiles,
	type RemotePolicy,
	roles,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { gbpRate } from "../fx.server";
import { expandTargets, placeIdsLiteral } from "../places/places.server";
import { publishShared } from "../publish.server";
import { nameFromBoardId, parseBoardUrl, SUPPORTED_BOARDS } from "./board-url";

export const PAGE_SIZE = 50;
/** The rank a Role with an unknown level counts as: mid. */
const DEFAULT_RANK = 30;

export interface RankProfile {
	level: string | null;
	/** Place ids. */
	targetPlaces: string[];
	stack: string[];
}

export interface RoleFilter {
	q?: string | undefined;
	/** Place ids. Undefined: the Profile's target Places. Empty: every location. */
	locations?: string[] | undefined;
	levels?: string[] | undefined;
	remoteOnly?: boolean | undefined;
	withPayOnly?: boolean | undefined;
	/** Only Roles first seen after this (the Digest). */
	since?: Date | undefined;
}

export interface RolePay {
	min: number | null;
	max: number | null;
	currency: string;
	/** Null when no FX rate is near the Role's date (`market.fx-gbp`). */
	gbpMin: number | null;
	gbpMax: number | null;
}

export interface RoleView {
	id: number;
	company: string;
	title: string;
	location: string;
	remotePolicy: RemotePolicy | null;
	level: string;
	pay: RolePay | null;
	applyUrl: string;
	firstSeenAt: Date;
	source: JobSourceSlug;
}

export interface RolesPage {
	roles: RoleView[];
	nextCursor: string | null;
}

export async function loadRankProfile(
	db: Db | Tx,
	sub: string,
): Promise<RankProfile> {
	const [row] = await db
		.select({
			level: profiles.level,
			targetPlaces: profiles.targetPlaces,
			stack: profiles.stack,
		})
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	return {
		level: row?.level ?? null,
		targetPlaces: row?.targetPlaces ?? [],
		stack: row?.stack ?? [],
	};
}

function escapeLike(text: string): string {
	return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function filterConditions(
	db: Db | Tx,
	profile: RankProfile,
	filter: RoleFilter,
): Promise<SQL[]> {
	const where: SQL[] = [];
	const targets = filter.locations ?? profile.targetPlaces;
	if (targets.length > 0) {
		// A Role with no Place, or not matched yet, matches no target.
		const ids = await expandTargets(db, targets);
		where.push(sql`${roles.placeIds} && ${placeIdsLiteral(ids)}::text[]`);
	}
	if (filter.levels && filter.levels.length > 0)
		where.push(inArray(roles.level, filter.levels));
	if (filter.remoteOnly) where.push(eq(roles.remotePolicy, "remote"));
	if (filter.withPayOnly) {
		const hasPay = or(isNotNull(roles.payMin), isNotNull(roles.payMax));
		if (hasPay) where.push(hasPay);
	}
	if (filter.since) where.push(gt(roles.firstSeenAt, filter.since));
	const q = filter.q?.trim();
	if (q) {
		const pattern = `%${escapeLike(q)}%`;
		const match = or(
			ilike(roles.title, pattern),
			sql`exists (select 1 from ${companies} where ${companies.id} = ${roles.companyId} and ${companies.displayName} ilike ${pattern})`,
		);
		if (match) where.push(match);
	}
	return where;
}

/** One page of the catalogue, deduped and ranked for the Profile. */
export async function queryRoles(
	db: Db | Tx,
	profile: RankProfile,
	filter: RoleFilter,
	page: { offset: number; limit: number },
): Promise<{ rows: RoleView[]; more: boolean }> {
	const where = await filterConditions(db, profile, filter);
	const deduped = db
		.selectDistinctOn([roles.dedupKey], {
			id: roles.id,
			companyId: roles.companyId,
			jobSourceId: roles.jobSourceId,
			title: roles.title,
			location: roles.location,
			remotePolicy: roles.remotePolicy,
			level: roles.level,
			postedAt: roles.postedAt,
			applyUrl: roles.applyUrl,
			description: roles.description,
			payMin: roles.payMin,
			payMax: roles.payMax,
			payCurrency: roles.payCurrency,
			firstSeenAt: roles.firstSeenAt,
		})
		.from(roles)
		.where(where.length > 0 ? and(...where) : undefined)
		.orderBy(
			roles.dedupKey,
			sql`(${roles.payMin} is null and ${roles.payMax} is null)`,
			asc(roles.firstSeenAt),
			asc(roles.id),
		)
		.as("d");

	const order: SQL[] = [];
	if (profile.level && isLevelSlug(profile.level))
		order.push(
			sql`abs(coalesce(${levels.rank}, ${DEFAULT_RANK}) - ${levelRank(profile.level)}) asc`,
		);
	const terms = profile.stack.map((t) => t.trim()).filter(Boolean);
	if (terms.length > 0) {
		const text = sql`(${deduped.title} || ' ' || coalesce(${deduped.description}, ''))`;
		const hits = sql.join(
			terms.map(
				(term) =>
					sql`(case when ${text} ilike ${`%${escapeLike(term)}%`} then 1 else 0 end)`,
			),
			sql` + `,
		);
		order.push(sql`(${hits}) desc`);
	}
	order.push(desc(deduped.firstSeenAt), desc(deduped.id));

	const rows = await db
		.select({
			id: deduped.id,
			company: companies.displayName,
			title: deduped.title,
			location: deduped.location,
			remotePolicy: deduped.remotePolicy,
			level: deduped.level,
			postedAt: deduped.postedAt,
			applyUrl: deduped.applyUrl,
			payMin: deduped.payMin,
			payMax: deduped.payMax,
			payCurrency: deduped.payCurrency,
			firstSeenAt: deduped.firstSeenAt,
			source: jobSources.slug,
		})
		.from(deduped)
		.innerJoin(companies, eq(companies.id, deduped.companyId))
		.innerJoin(jobSources, eq(jobSources.id, deduped.jobSourceId))
		.leftJoin(levels, eq(levels.slug, deduped.level))
		.orderBy(...order)
		.limit(page.limit + 1)
		.offset(page.offset);

	const rates = new Map<string, Promise<number | null>>();
	const rateFor = (currency: string, day: string) => {
		const key = `${currency}:${day}`;
		let rate = rates.get(key);
		if (!rate) {
			rate = gbpRate(db, currency, day);
			rates.set(key, rate);
		}
		return rate;
	};
	const views = await Promise.all(
		rows.slice(0, page.limit).map(async (row): Promise<RoleView> => {
			let pay: RolePay | null = null;
			if (row.payMin !== null || row.payMax !== null) {
				const currency = (row.payCurrency ?? "GBP").trim().toUpperCase();
				const day = (row.postedAt ?? row.firstSeenAt)
					.toISOString()
					.slice(0, 10);
				const rate = await rateFor(currency, day);
				const gbp = (n: number | null) =>
					n === null || rate === null ? null : Math.round(n * rate);
				pay = {
					min: row.payMin,
					max: row.payMax,
					currency,
					gbpMin: gbp(row.payMin),
					gbpMax: gbp(row.payMax),
				};
			}
			return {
				id: row.id,
				company: row.company,
				title: row.title,
				location: row.location,
				remotePolicy: row.remotePolicy,
				level: row.level,
				pay,
				applyUrl: row.applyUrl,
				firstSeenAt: row.firstSeenAt,
				source: row.source,
			};
		}),
	);
	return { rows: views, more: rows.length > page.limit };
}

function offsetOf(cursor: string | undefined): number {
	if (!cursor) return 0;
	const n = Number(cursor);
	return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** `listJobs`: a page for the User `sub`, with an offset cursor. */
export async function listRolesFor(
	db: Db | Tx,
	sub: string,
	filter: RoleFilter,
	cursor?: string,
): Promise<RolesPage> {
	const profile = await loadRankProfile(db, sub);
	const offset = offsetOf(cursor);
	const { rows, more } = await queryRoles(db, profile, filter, {
		offset,
		limit: PAGE_SIZE,
	});
	return { roles: rows, nextCursor: more ? String(offset + PAGE_SIZE) : null };
}

// ---------------------------------------------------------------------------
// Job Source notices for the Roles screen

export interface SourceNotice {
	slug: JobSourceSlug;
	status: "blocked" | "failed";
	/** When the current run of blocked or failed runs began. */
	since: Date | null;
}

/** Enabled Job Sources whose last run was blocked or failed, and since when. */
export async function sourceNotices(db: Db | Tx): Promise<SourceNotice[]> {
	const sources = await db
		.select({
			id: jobSources.id,
			slug: jobSources.slug,
			lastStatus: jobSources.lastStatus,
		})
		.from(jobSources)
		.where(
			and(
				eq(jobSources.enabled, true),
				inArray(jobSources.lastStatus, ["blocked", "failed"]),
			),
		)
		.orderBy(asc(jobSources.id));
	const out: SourceNotice[] = [];
	for (const source of sources) {
		if (source.lastStatus !== "blocked" && source.lastStatus !== "failed")
			continue;
		const [row] = await db
			.select({ since: sql<Date | null>`min(${jobSourceRuns.startedAt})` })
			.from(jobSourceRuns)
			.where(
				and(
					eq(jobSourceRuns.jobSourceId, source.id),
					eq(jobSourceRuns.status, source.lastStatus),
					sql`${jobSourceRuns.startedAt} > coalesce((
						select max(r.started_at) from job_source_runs r
						where r.job_source_id = ${source.id}
						and r.status not in (${source.lastStatus}, 'running', 'skipped')
					), '-infinity'::timestamptz)`,
				),
			);
		const since = row?.since ?? null;
		out.push({
			slug: source.slug,
			status: source.lastStatus,
			since: since === null ? null : new Date(since),
		});
	}
	return out;
}

// ---------------------------------------------------------------------------
// addCompany

export interface AddedCompany {
	id: number;
	slug: string;
	displayName: string;
	atsType: AtsType;
	atsId: string;
}

export type AddCompanyResult =
	| { ok: true; company: AddedCompany }
	| { ok: false; reason: "unsupported_board"; supported: readonly string[] }
	| { ok: false; reason: "exists"; company: string };

/**
 * `jobs.add-company`: the board joins the collection list for every User;
 * its Roles come with the next `collect.ats` run.
 */
export async function addCompanyBoard(
	db: Db,
	sub: string,
	boardUrl: string,
	source: string | null,
): Promise<AddCompanyResult> {
	const board = parseBoardUrl(boardUrl);
	if (!board)
		return {
			ok: false,
			reason: "unsupported_board",
			supported: SUPPORTED_BOARDS,
		};
	return db.transaction(async (tx): Promise<AddCompanyResult> => {
		const [existing] = await tx
			.select({ displayName: companies.displayName })
			.from(companies)
			.where(
				and(
					eq(companies.atsType, board.atsType),
					eq(companies.atsId, board.atsId),
				),
			);
		if (existing)
			return { ok: false, reason: "exists", company: existing.displayName };
		const name = nameFromBoardId(board.atsId);
		let company = await findOrCreateCompany(tx, name, sub);
		if (company?.atsType) {
			// The slug belongs to a company with another board: keep both.
			company = await findOrCreateCompany(tx, `${name} ${board.atsType}`, sub);
		}
		if (!company || company.atsType) throw new Error(`no company for ${name}`);
		const [updated] = await tx
			.update(companies)
			.set({ atsType: board.atsType, atsId: board.atsId, boardStatus: null })
			.where(eq(companies.id, company.id))
			.returning();
		if (!updated?.atsType || !updated.atsId) throw new Error("board not saved");
		await publishShared(tx, [jobsKeys.all, adminKeys.all], source);
		return {
			ok: true,
			company: {
				id: updated.id,
				slug: updated.slug,
				displayName: updated.displayName,
				atsType: updated.atsType,
				atsId: updated.atsId,
			},
		};
	});
}
