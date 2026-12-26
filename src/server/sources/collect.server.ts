/**
 * The Job Source runs (contracts/jobs.md, research R7): each makes one
 * attempt per request through HttpGet, never retries, and stops at the
 * first 401, 403 or 429 with status `blocked` (levels.fyi and LinkedIn at
 * any answer that is not a page). Each writes a `job_source_runs` row and
 * the Job Source's `last_*` columns (store.server.ts).
 */
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { jobsKeys, marketKeys } from "#/lib/query-keys";
import {
	type AtsType,
	type BoardStatus,
	companies,
	fxRates,
	type JobSourceStatus,
} from "../db/schema.server";
import type { Db } from "../db.server";
import type {
	Clock,
	HttpGet,
	HttpRequestInit,
	HttpResponse,
} from "../externals/types";
import { publishShared } from "../publish.server";
import { boardUrl, parseBoard } from "./ats";
import { type CdioNotification, diffToRoles } from "./changedetection";
import { frankfurterUrl, parseFrankfurter } from "./frankfurter";
import { HN_SEARCH_URL, hnItemUrl, parseHnStory, pickHiringStory } from "./hn";
import {
	LEVELS_FYI_FAMILIES,
	levelsFyiUrl,
	parseRoleMdDoc,
	roleMdToCompPoints,
} from "./levels-fyi";
import {
	BROWSER_USER_AGENT,
	LINKEDIN_SEARCH_TERMS,
	linkedinSearchUrl,
	parseLinkedinCards,
} from "./linkedin";
import {
	companiesByName,
	finishRun,
	type Run,
	startRun,
	upsertCompPoints,
	upsertRoles,
} from "./store.server";
import { surveyTablesFromPdf } from "./survey-pdf.server";
import type { ScrapedRole } from "./types";
import {
	BENCHMARK_NAME,
	rowsFromTables,
	rowsToCompPoints,
	SURVEYS,
} from "./uk-surveys";

export interface SourceContext {
	db: Db;
	http: HttpGet;
	clock: Clock;
	signal: AbortSignal;
	/** Waits between requests to one site; the handlers make it a no-op against the fakes. */
	pause(ms: number): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 30_000;
const ATS_IN_FLIGHT = 8;
const ATS_TYPES: readonly AtsType[] = ["greenhouse", "lever", "ashby"];
/** levels.fyi: 3 s between requests, as job-hunter did. */
const LEVELS_FYI_GAP_MS = 3_000;
/** LinkedIn: 3 to 7 s between pages, as python-jobspy did. */
const LINKEDIN_GAP_MS = { min: 3_000, max: 7_000 };
/** fx.refresh fetches at most this many missing days in one run. */
export const FX_MAX_DAYS = 10;

type Fetched =
	| { kind: "response"; response: HttpResponse }
	| { kind: "error"; message: string };

/** Statuses that end a run: the site refused us, so the next request would too. */
export function isRefusal(status: number): boolean {
	return status === 401 || status === 403 || status === 429;
}

function today(clock: Clock): string {
	return clock.now().toISOString().slice(0, 10);
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

/** One GET, counted on the run; a network failure is a result, not a throw. */
async function fetchOnce(
	ctx: SourceContext,
	run: Run,
	url: string,
	headers?: Record<string, string>,
): Promise<Fetched> {
	run.tally.requests += 1;
	const init: HttpRequestInit = {
		signal: AbortSignal.any([
			ctx.signal,
			AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		]),
		...(headers ? { headers } : {}),
	};
	try {
		return { kind: "response", response: await ctx.http.get(url, init) };
	} catch (err) {
		return { kind: "error", message: `${hostOf(url)}: ${messageOf(err)}` };
	}
}

/** Runs `work` over `items` with at most `limit` at a time. */
async function inPool<T>(
	items: readonly T[],
	limit: number,
	work: (item: T) => Promise<void>,
): Promise<void> {
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const item = items[next];
			next += 1;
			if (item !== undefined) await work(item);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, lane),
	);
}

/** Runs `body`; an unexpected throw closes the run as `failed` and fails the job. */
async function guarded(
	ctx: SourceContext,
	run: Run,
	body: () => Promise<{ status: JobSourceStatus; error: string | null }>,
): Promise<void> {
	let outcome: { status: JobSourceStatus; error: string | null };
	try {
		outcome = await body();
	} catch (err) {
		await finishRun(ctx.db, run, "failed", messageOf(err), ctx.clock.now());
		throw err;
	}
	await finishRun(ctx.db, run, outcome.status, outcome.error, ctx.clock.now());
}

async function saveRoles(
	ctx: SourceContext,
	run: Run,
	found: readonly ScrapedRole[],
): Promise<void> {
	if (found.length === 0) return;
	await ctx.db.transaction(async (tx) => {
		const byName = await companiesByName(
			tx,
			found.map((r) => r.companyName),
		);
		const items = found.flatMap((role) => {
			const company = byName.get(role.companyName);
			return company ? [{ company, role }] : [];
		});
		const written = await upsertRoles(
			tx,
			run.source.id,
			items,
			ctx.clock.now(),
		);
		run.tally.rolesUpserted += written;
	});
}

// ---------------------------------------------------------------------------
// collect.ats

async function setBoardStatus(
	db: Db,
	companyId: number,
	status: BoardStatus,
): Promise<void> {
	await db
		.update(companies)
		.set({ boardStatus: status })
		.where(eq(companies.id, companyId));
}

/** Greenhouse, Lever and Ashby: one run each, one GET per board, 8 in flight. */
export async function collectAts(ctx: SourceContext): Promise<void> {
	const boards = await ctx.db
		.select({
			id: companies.id,
			slug: companies.slug,
			displayName: companies.displayName,
			atsType: companies.atsType,
			atsId: companies.atsId,
		})
		.from(companies)
		.where(and(isNotNull(companies.atsType), isNotNull(companies.atsId)))
		.orderBy(asc(companies.slug));
	for (const atsType of ATS_TYPES) {
		const run = await startRun(ctx.db, atsType, ctx.clock.now());
		if (!run) continue;
		const mine = boards.filter((b) => b.atsType === atsType);
		await guarded(ctx, run, async () => {
			let refused: string | null = null;
			let firstError: string | null = null;
			let failed = 0;
			await inPool(mine, ATS_IN_FLIGHT, async (board) => {
				if (refused !== null || board.atsId === null) return;
				const url = boardUrl(atsType, board.atsId);
				const fetched = await fetchOnce(ctx, run, url);
				if (fetched.kind === "error") {
					failed += 1;
					firstError ??= fetched.message;
					await setBoardStatus(ctx.db, board.id, "error");
					return;
				}
				const { status } = fetched.response;
				if (isRefusal(status)) {
					refused ??= `HTTP ${status} from ${hostOf(url)}`;
					return;
				}
				if (status === 404 || status === 410) {
					await setBoardStatus(ctx.db, board.id, "not_found");
					return;
				}
				if (status !== 200) {
					failed += 1;
					firstError ??= `HTTP ${status} for ${board.slug}`;
					await setBoardStatus(ctx.db, board.id, "error");
					return;
				}
				let payload: unknown;
				try {
					payload = await fetched.response.json();
				} catch {
					failed += 1;
					firstError ??= `${board.slug}: not JSON`;
					await setBoardStatus(ctx.db, board.id, "error");
					return;
				}
				const found = parseBoard(atsType, board.displayName, payload);
				await ctx.db.transaction(async (tx) => {
					const written = await upsertRoles(
						tx,
						run.source.id,
						found.map((role) => ({ company: board, role })),
						ctx.clock.now(),
					);
					run.tally.rolesUpserted += written;
					await tx
						.update(companies)
						.set({ boardStatus: "ok" })
						.where(eq(companies.id, board.id));
				});
			});
			if (refused !== null) return { status: "blocked", error: refused };
			if (failed === 0) return { status: "ok", error: null };
			return {
				status: failed === mine.length ? "failed" : "partial",
				error: `${failed} of ${mine.length} boards failed; first: ${firstError}`,
			};
		});
	}
}

// ---------------------------------------------------------------------------
// collect.hn

function refusedOrFailed(
	status: number,
	url: string,
): { status: JobSourceStatus; error: string } {
	return {
		status: isRefusal(status) ? "blocked" : "failed",
		error: `HTTP ${status} from ${hostOf(url)}`,
	};
}

/** The newest "Who is hiring?" story and its top-level comments: two GETs. */
export async function collectHn(ctx: SourceContext): Promise<void> {
	const run = await startRun(ctx.db, "hn", ctx.clock.now());
	if (!run) return;
	await guarded(ctx, run, async () => {
		const search = await fetchOnce(ctx, run, HN_SEARCH_URL);
		if (search.kind === "error")
			return { status: "failed", error: search.message };
		if (search.response.status !== 200)
			return refusedOrFailed(search.response.status, HN_SEARCH_URL);
		const storyId = pickHiringStory(await search.response.json());
		if (storyId === null)
			return {
				status: "failed",
				error: "no Who is hiring story in the search",
			};
		const url = hnItemUrl(storyId);
		const item = await fetchOnce(ctx, run, url);
		if (item.kind === "error") return { status: "failed", error: item.message };
		if (item.response.status !== 200)
			return refusedOrFailed(item.response.status, url);
		await saveRoles(ctx, run, parseHnStory(await item.response.json()));
		return { status: "ok", error: null };
	});
}

// ---------------------------------------------------------------------------
// collect.linkedin_guest

/** 4 search terms, first page each; the first answer that is not a page ends the run. */
export async function collectLinkedin(ctx: SourceContext): Promise<void> {
	const run = await startRun(ctx.db, "linkedin_guest", ctx.clock.now());
	if (!run) return;
	await guarded(ctx, run, async () => {
		const found: ScrapedRole[] = [];
		let outcome: { status: JobSourceStatus; error: string | null } = {
			status: "ok",
			error: null,
		};
		for (const [i, term] of LINKEDIN_SEARCH_TERMS.entries()) {
			if (i > 0)
				await ctx.pause(
					LINKEDIN_GAP_MS.min +
						Math.random() * (LINKEDIN_GAP_MS.max - LINKEDIN_GAP_MS.min),
				);
			const url = linkedinSearchUrl(term);
			const page = await fetchOnce(ctx, run, url, {
				"user-agent": BROWSER_USER_AGENT,
			});
			if (page.kind === "error") {
				outcome = { status: "failed", error: page.message };
				break;
			}
			if (page.response.status !== 200) {
				outcome = {
					status: "blocked",
					error: `HTTP ${page.response.status} from ${hostOf(url)}`,
				};
				break;
			}
			found.push(...parseLinkedinCards(await page.response.text()));
		}
		await saveRoles(ctx, run, found);
		return outcome;
	});
}

// ---------------------------------------------------------------------------
// collect.levels_fyi

/**
 * Each board company x 6 job families, 3 s apart. A 404 means levels.fyi
 * has no page for that pair and the run goes on; any other answer that is
 * not 200 (since 2026-11-15, a 202) ends the run as `blocked`.
 */
export async function collectLevelsFyi(ctx: SourceContext): Promise<void> {
	const run = await startRun(ctx.db, "levels_fyi", ctx.clock.now());
	if (!run) return;
	const boards = await ctx.db
		.select({
			id: companies.id,
			slug: companies.slug,
			displayName: companies.displayName,
		})
		.from(companies)
		.where(isNotNull(companies.atsType))
		.orderBy(asc(companies.slug));
	await guarded(ctx, run, async () => {
		let first = true;
		for (const company of boards) {
			for (const family of LEVELS_FYI_FAMILIES) {
				if (!first) await ctx.pause(LEVELS_FYI_GAP_MS);
				first = false;
				const url = levelsFyiUrl(company.slug, family[0]);
				const page = await fetchOnce(ctx, run, url);
				if (page.kind === "error")
					return { status: "failed", error: page.message };
				const { status } = page.response;
				if (status === 404) continue;
				if (status !== 200)
					return {
						status: "blocked",
						error: `HTTP ${status} from ${hostOf(url)}`,
					};
				const points = roleMdToCompPoints(
					company,
					parseRoleMdDoc(await page.response.text()),
					family,
				);
				if (points.length === 0) continue;
				const written = await upsertCompPoints(
					ctx.db,
					run.source.id,
					points.map((point) => ({ companyId: company.id, point })),
					today(ctx.clock),
				);
				run.tally.pointsUpserted += written;
			}
		}
		return { status: "ok", error: null };
	});
}

// ---------------------------------------------------------------------------
// collect.uk_surveys

/**
 * One GET per survey PDF, each its own run. A refusal ends the job, so the
 * second survey is not asked for. Every run parses the PDF again: no column
 * holds the last PDF's sha256, and the upsert gives the same rows.
 */
export async function collectUkSurveys(ctx: SourceContext): Promise<void> {
	for (const survey of SURVEYS) {
		const run = await startRun(ctx.db, survey.slug, ctx.clock.now());
		if (!run) continue;
		let refused = false;
		await guarded(ctx, run, async () => {
			const pdf = await fetchOnce(ctx, run, survey.url);
			if (pdf.kind === "error") return { status: "failed", error: pdf.message };
			const { status } = pdf.response;
			if (status !== 200) {
				refused = isRefusal(status);
				return refusedOrFailed(status, survey.url);
			}
			const type = pdf.response.headers.get("content-type") ?? "";
			if (!type.includes("pdf"))
				return { status: "failed", error: `not a PDF (${type || "no type"})` };
			const tables = await surveyTablesFromPdf(await pdf.response.bytes());
			const points = rowsToCompPoints(rowsFromTables(tables));
			if (points.length === 0)
				return { status: "failed", error: "no salary table found in the PDF" };
			await ctx.db.transaction(async (tx) => {
				const byName = await companiesByName(tx, [BENCHMARK_NAME]);
				const company = byName.get(BENCHMARK_NAME);
				if (!company) throw new Error("no benchmark company");
				const written = await upsertCompPoints(
					tx,
					run.source.id,
					points.map((point) => ({ companyId: company.id, point })),
					today(ctx.clock),
				);
				run.tally.pointsUpserted += written;
			});
			return { status: "ok", error: null };
		});
		if (refused) return;
	}
}

// ---------------------------------------------------------------------------
// cdio.notification

/** One changedetection.io notification's diff lines as Roles. */
export async function collectCdio(
	ctx: SourceContext,
	notification: CdioNotification,
): Promise<void> {
	const run = await startRun(ctx.db, "changedetection", ctx.clock.now());
	if (!run) return;
	await guarded(ctx, run, async () => {
		await saveRoles(ctx, run, diffToRoles(notification));
		return { status: "ok", error: null };
	});
}

// ---------------------------------------------------------------------------
// fx.refresh

function addDays(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

/** The days fx.refresh asks for: after the newest stored day, up to today, at most FX_MAX_DAYS. */
export function missingDays(newest: string | null, todayDay: string): string[] {
	if (newest !== null && newest >= todayDay) return [];
	const start = newest === null ? todayDay : addDays(newest, 1);
	const floor = addDays(todayDay, -(FX_MAX_DAYS - 1));
	const days: string[] = [];
	for (
		let day = start < floor ? floor : start;
		day <= todayDay;
		day = addDays(day, 1)
	)
		days.push(day);
	return days;
}

/**
 * One Frankfurter GET per missing day. Rates are stored under the day asked
 * for (Frankfurter answers a weekend with the last trading day), as
 * job-hunter did. Any answer that is not 200 ends the run and fails the job.
 */
export async function refreshFx(ctx: SourceContext): Promise<number> {
	const [newest] = await ctx.db
		.select({ date: fxRates.date })
		.from(fxRates)
		.orderBy(desc(fxRates.date))
		.limit(1);
	let stored = 0;
	for (const day of missingDays(newest?.date ?? null, today(ctx.clock))) {
		const url = frankfurterUrl(day);
		const response = await ctx.http.get(url, {
			signal: AbortSignal.any([
				ctx.signal,
				AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			]),
		});
		if (response.status !== 200)
			throw new Error(
				`fx.refresh: HTTP ${response.status} from ${hostOf(url)}`,
			);
		const rates = parseFrankfurter(await response.json());
		await ctx.db.transaction(async (tx) => {
			await tx
				.insert(fxRates)
				.values(rates.map((r) => ({ date: day, ...r })))
				.onConflictDoUpdate({
					target: [fxRates.date, fxRates.currency],
					set: { gbpRate: sql`excluded.gbp_rate` },
				});
			await publishShared(tx, [marketKeys.all, jobsKeys.all]);
		});
		stored += rates.length;
	}
	return stored;
}
