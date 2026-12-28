/**
 * Writes for the Job Sources: one `job_source_runs` row per run, the Job
 * Source's `last_*` columns, Roles upserted on `(job_source_id,
 * external_id)`, each matched to the Places its location names
 * (`jobs.place-match`), and Job Source Comp Points on `(job_source_id,
 * external_key)`. A run's last write publishes the shared query key inside
 * its transaction (constitution, "Writes notify inside their transaction").
 */
import { eq, sql } from "drizzle-orm";
import { mapLevel } from "#/lib/levels";
import { locationBucket } from "#/lib/location";
import { adminKeys, jobsKeys, marketKeys } from "#/lib/query-keys";
import { findOrCreateCompany } from "../companies.server";
import {
	type Company,
	compPoints,
	type JobSource,
	type JobSourceSlug,
	type JobSourceStatus,
	jobSourceRuns,
	jobSources,
	roles,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { matchPlaces } from "../places/match";
import { loadPlaceIndex } from "../places/match.server";
import { publishShared } from "../publish.server";
import { makeDedupKey } from "./dedup";
import type { ScrapedCompPoint, ScrapedRole } from "./types";

const CHUNK = 500;

export interface Tally {
	requests: number;
	rolesUpserted: number;
	pointsUpserted: number;
}

export interface Run {
	source: JobSource;
	runId: number;
	tally: Tally;
}

export async function jobSourceBySlug(
	db: Db | Tx,
	slug: JobSourceSlug,
): Promise<JobSource> {
	const [source] = await db
		.select()
		.from(jobSources)
		.where(eq(jobSources.slug, slug));
	if (!source) throw new Error(`no job source ${slug}`);
	return source;
}

/**
 * Opens a run. A Job Source that is turned off gets a finished `skipped`
 * run and null, and its `last_*` columns stay as they were.
 */
export async function startRun(
	db: Db,
	slug: JobSourceSlug,
	now: Date,
): Promise<Run | null> {
	const source = await jobSourceBySlug(db, slug);
	if (!source.enabled) {
		await db.insert(jobSourceRuns).values({
			jobSourceId: source.id,
			startedAt: now,
			finishedAt: now,
			status: "skipped",
		});
		return null;
	}
	const [row] = await db
		.insert(jobSourceRuns)
		.values({ jobSourceId: source.id, startedAt: now, status: "running" })
		.returning({ id: jobSourceRuns.id });
	if (!row) throw new Error("no run row");
	return {
		source,
		runId: row.id,
		tally: { requests: 0, rolesUpserted: 0, pointsUpserted: 0 },
	};
}

/** Closes the run, sets the Job Source's `last_*` and publishes its shared key and the admin key. */
export async function finishRun(
	db: Db,
	run: Run,
	status: JobSourceStatus,
	error: string | null,
	now: Date,
): Promise<void> {
	const count =
		run.source.produces === "roles"
			? run.tally.rolesUpserted
			: run.tally.pointsUpserted;
	await db.transaction(async (tx) => {
		await tx
			.update(jobSourceRuns)
			.set({
				finishedAt: now,
				status,
				requests: run.tally.requests,
				rolesUpserted: run.tally.rolesUpserted,
				pointsUpserted: run.tally.pointsUpserted,
				error,
			})
			.where(eq(jobSourceRuns.id, run.runId));
		await tx
			.update(jobSources)
			.set({
				lastRunAt: now,
				lastStatus: status,
				lastError: error,
				lastCount: count,
			})
			.where(eq(jobSources.id, run.source.id));
		await publishShared(tx, [
			run.source.produces === "roles" ? jobsKeys.all : marketKeys.all,
			adminKeys.all,
		]);
	});
}

/** The company for each name (created when new); names with no slug are left out. */
export async function companiesByName(
	tx: Db | Tx,
	names: Iterable<string>,
): Promise<Map<string, Company>> {
	const out = new Map<string, Company>();
	for (const name of new Set(names)) {
		const company = await findOrCreateCompany(tx, name);
		if (company) out.set(name, company);
	}
	return out;
}

/** Upserts Roles of one Job Source; the count of rows written. */
export async function upsertRoles(
	tx: Db | Tx,
	jobSourceId: number,
	items: readonly {
		company: Pick<Company, "id" | "slug">;
		role: ScrapedRole;
	}[],
	now: Date,
): Promise<number> {
	const unique = new Map<string, (typeof items)[number]>();
	for (const item of items) {
		const externalId = item.role.externalId.slice(0, 200);
		unique.set(externalId, item);
	}
	const places = await loadPlaceIndex(tx);
	const values = [...unique.entries()].map(
		([externalId, { company, role }]) => ({
			companyId: company.id,
			jobSourceId,
			externalId,
			title: role.title,
			location: role.location ?? "",
			locationBucket: locationBucket(role.location, role.remotePolicy)
				.slice(0, 32)
				.replace(/-+$/, ""),
			remotePolicy: role.remotePolicy,
			placeIds: matchPlaces(places, role.location, role.remotePolicy),
			level: mapLevel(role.title).slug,
			postedAt: role.postedAt,
			applyUrl: role.applyUrl,
			description: role.description,
			payMin: role.payMin,
			payMax: role.payMax,
			payCurrency: role.payCurrency?.slice(0, 3) ?? null,
			dedupKey: makeDedupKey(company.slug, role.title, role.location),
			firstSeenAt: now,
			lastSeenAt: now,
		}),
	);
	let written = 0;
	for (let i = 0; i < values.length; i += CHUNK) {
		const rows = await tx
			.insert(roles)
			.values(values.slice(i, i + CHUNK))
			.onConflictDoUpdate({
				target: [roles.jobSourceId, roles.externalId],
				set: {
					companyId: sql`excluded.company_id`,
					title: sql`excluded.title`,
					location: sql`excluded.location`,
					locationBucket: sql`excluded.location_bucket`,
					remotePolicy: sql`excluded.remote_policy`,
					placeIds: sql`excluded.place_ids`,
					level: sql`excluded.level`,
					postedAt: sql`excluded.posted_at`,
					applyUrl: sql`excluded.apply_url`,
					description: sql`excluded.description`,
					payMin: sql`excluded.pay_min`,
					payMax: sql`excluded.pay_max`,
					payCurrency: sql`excluded.pay_currency`,
					dedupKey: sql`excluded.dedup_key`,
					lastSeenAt: sql`excluded.last_seen_at`,
				},
			})
			.returning({ id: roles.id });
		written += rows.length;
	}
	return written;
}

/**
 * Upserts Job Source Comp Points in place: amounts, level and bucket are
 * refreshed and `last_seen_on` moves; `observed_on` stays the first day seen.
 */
export async function upsertCompPoints(
	tx: Db | Tx,
	jobSourceId: number,
	items: readonly { companyId: number; point: ScrapedCompPoint }[],
	today: string,
): Promise<number> {
	const unique = new Map<string, (typeof items)[number]>();
	for (const item of items) unique.set(item.point.externalKey, item);
	const values = [...unique.values()].map(({ companyId, point }) => ({
		origin: "job_source" as const,
		jobSourceId,
		externalKey: point.externalKey,
		companyId,
		level: point.level,
		locationBucket: point.locationBucket.slice(0, 32),
		currency: point.currency.slice(0, 3),
		baseMin: point.base?.min ?? null,
		baseMax: point.base?.max ?? null,
		totalMin: point.total?.min ?? null,
		totalMax: point.total?.max ?? null,
		observedOn: today,
		lastSeenOn: today,
	}));
	let written = 0;
	for (let i = 0; i < values.length; i += CHUNK) {
		const rows = await tx
			.insert(compPoints)
			.values(values.slice(i, i + CHUNK))
			.onConflictDoUpdate({
				target: [compPoints.jobSourceId, compPoints.externalKey],
				targetWhere: sql`${compPoints.externalKey} is not null`,
				set: {
					companyId: sql`excluded.company_id`,
					level: sql`excluded.level`,
					locationBucket: sql`excluded.location_bucket`,
					currency: sql`excluded.currency`,
					baseMin: sql`excluded.base_min`,
					baseMax: sql`excluded.base_max`,
					totalMin: sql`excluded.total_min`,
					totalMax: sql`excluded.total_max`,
					lastSeenOn: sql`excluded.last_seen_on`,
				},
			})
			.returning({ id: compPoints.id });
		written += rows.length;
	}
	return written;
}
