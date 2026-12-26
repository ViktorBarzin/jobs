/**
 * Company Research (US6, `research.on-demand`, `research.cache-24h`).
 *
 * `requestResearchFor` runs on the web server: it reuses a `done` report
 * younger than 24 hours for the same User and company, or a `running` one
 * still within its job's expiry, and otherwise inserts a `running` row and
 * sends `research.run` in the same transaction. `runResearch` is the job:
 * one `complete()` on the User's LLM Key, or the house model for the Admin.
 */
import { getLogger } from "@viktorbarzin/log";
import { ApiError } from "@viktorbarzin/runtime";
import { and, countDistinct, desc, eq, gt, sql } from "drizzle-orm";

import { researchKeys } from "#/lib/query-keys";
import { companySlug } from "../companies.server";
import {
	companies,
	companyResearch,
	type ResearchState,
	recruiterThreads,
	roles,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { isLlmError } from "../externals/llm-error";
import type { LlmProvider } from "../externals/types";
import type { JobSender } from "../jobs/send.server";
import { clearLlmError, noteLlmError } from "../llm-status.server";
import { publishToUser } from "../publish.server";
import type { MarketSeam } from "../seams";
import {
	finishReport,
	RESEARCH_MAX_TOKENS,
	RESEARCH_SYSTEM,
	researchUserMessage,
} from "./prompts.server";

const log = getLogger("jobs.research");

const HOUR_MS = 60 * 60 * 1000;
/** A `done` report is reused for this long (`research.cache-24h`). */
export const CACHE_MS = 24 * HOUR_MS;
/** A `running` row is reused while its job may still run (queues.server.ts expiry). */
const RUNNING_MS = 30 * 60 * 1000;
/** A Role counts as open when a Job Source saw it this recently. */
const OPEN_ROLE_MS = 14 * 24 * HOUR_MS;

interface ThreadCompany {
	threadId: string;
	companyName: string | null;
	companyId: number | null;
	companySlug: string | null;
}

/** The User's thread and its company, or 404 (`access.own-data-only`). */
async function threadCompany(
	db: Db | Tx,
	sub: string,
	threadId: string,
): Promise<ThreadCompany> {
	const [row] = await db
		.select({
			threadId: recruiterThreads.id,
			companyName: recruiterThreads.companyName,
			companyId: recruiterThreads.companyId,
			companySlug: companies.slug,
		})
		.from(recruiterThreads)
		.leftJoin(companies, eq(companies.id, recruiterThreads.companyId))
		.where(
			and(eq(recruiterThreads.id, threadId), eq(recruiterThreads.userSub, sub)),
		);
	if (!row) throw new ApiError(404, "not_found", "no such Recruiter Thread");
	return row;
}

/** The company slug, or the normalised name when no company row exists; null with no company. */
export function companyKeyOf(thread: {
	companyName: string | null;
	companySlug: string | null;
}): string | null {
	if (thread.companySlug) return thread.companySlug;
	const slug = companySlug(thread.companyName ?? "");
	return slug || null;
}

export interface RequestResearchDeps {
	db: Db;
	llm: LlmProvider;
	send: JobSender;
	now: Date;
}

export async function requestResearchFor(
	deps: RequestResearchDeps,
	sub: string,
	threadId: string,
): Promise<{ id: string; cached: boolean }> {
	const thread = await threadCompany(deps.db, sub, threadId);
	const companyKey = companyKeyOf(thread);
	if (!companyKey)
		throw new ApiError(
			409,
			"no_company",
			"this Recruiter Thread names no company",
		);
	const llm = await deps.llm.forUser(sub);
	if (!llm)
		throw new ApiError(
			409,
			"no_llm_key",
			"Company Research runs on your LLM Key; add one in Settings",
		);
	return deps.db.transaction(async (tx) => {
		// One request at a time per User and company, so a double tap makes one call.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${`research:${sub}:${companyKey}`}))`,
		);
		const [done] = await tx
			.select({ id: companyResearch.id })
			.from(companyResearch)
			.where(
				and(
					eq(companyResearch.userSub, sub),
					eq(companyResearch.companyKey, companyKey),
					eq(companyResearch.state, "done"),
					gt(
						companyResearch.createdAt,
						new Date(deps.now.getTime() - CACHE_MS),
					),
				),
			)
			.orderBy(desc(companyResearch.createdAt))
			.limit(1);
		if (done) return { id: done.id, cached: true };
		const [running] = await tx
			.select({ id: companyResearch.id })
			.from(companyResearch)
			.where(
				and(
					eq(companyResearch.userSub, sub),
					eq(companyResearch.companyKey, companyKey),
					eq(companyResearch.state, "running"),
					gt(
						companyResearch.createdAt,
						new Date(deps.now.getTime() - RUNNING_MS),
					),
				),
			)
			.limit(1);
		if (running) return { id: running.id, cached: false };
		const [row] = await tx
			.insert(companyResearch)
			.values({
				userSub: sub,
				companyKey,
				threadId,
				backend: llm.backend,
				model: llm.model,
				state: "running",
				createdAt: deps.now,
			})
			.returning({ id: companyResearch.id });
		if (!row) throw new Error("company_research insert returned nothing");
		await deps.send.send("research.run", { researchId: row.id }, { tx });
		await publishToUser(tx, sub, [researchKeys.thread(threadId)]);
		return { id: row.id, cached: false };
	});
}

export interface ResearchView {
	/** The company the report is about, as the thread names it; null with no company. */
	company: string | null;
	report: {
		id: string;
		state: ResearchState;
		/** Markdown; null while running. */
		markdown: string | null;
		error: string | null;
		createdAt: string;
	} | null;
}

/** The latest report for the thread's company, for the ResearchPanel. */
export async function researchForThread(
	db: Db,
	sub: string,
	threadId: string,
): Promise<ResearchView> {
	const thread = await threadCompany(db, sub, threadId);
	const companyKey = companyKeyOf(thread);
	if (!companyKey) return { company: null, report: null };
	const [row] = await db
		.select()
		.from(companyResearch)
		.where(
			and(
				eq(companyResearch.userSub, sub),
				eq(companyResearch.companyKey, companyKey),
			),
		)
		.orderBy(desc(companyResearch.createdAt))
		.limit(1);
	return {
		company: thread.companyName ?? companyKey,
		report: row
			? {
					id: row.id,
					state: row.state,
					markdown: row.report,
					error: row.error,
					createdAt: row.createdAt.toISOString(),
				}
			: null,
	};
}

export interface RunResearchDeps {
	db: Db;
	llm: LlmProvider;
	market: MarketSeam;
	now: Date;
}

/** `research.run`: one LLM call, then the report or the error on the row. */
export async function runResearch(
	deps: RunResearchDeps,
	researchId: string,
): Promise<void> {
	const { db } = deps;
	const [row] = await db
		.select()
		.from(companyResearch)
		.where(
			and(
				eq(companyResearch.id, researchId),
				eq(companyResearch.state, "running"),
			),
		);
	if (!row) return;
	const sub = row.userSub;
	const keys = row.threadId ? [researchKeys.thread(row.threadId)] : [];

	async function fail(message: string): Promise<void> {
		await db.transaction(async (tx) => {
			await tx
				.update(companyResearch)
				.set({ state: "failed", error: message.slice(0, 2000) })
				.where(eq(companyResearch.id, researchId));
			if (keys.length > 0) await publishToUser(tx, sub, keys);
		});
	}

	const [thread] = row.threadId
		? await db
				.select({
					companyName: recruiterThreads.companyName,
					companyId: recruiterThreads.companyId,
					roleTitle: recruiterThreads.roleTitle,
					level: recruiterThreads.level,
				})
				.from(recruiterThreads)
				.where(
					and(
						eq(recruiterThreads.id, row.threadId),
						eq(recruiterThreads.userSub, sub),
					),
				)
		: [];
	const [company] = thread?.companyId
		? await db
				.select({ id: companies.id, name: companies.displayName })
				.from(companies)
				.where(eq(companies.id, thread.companyId))
		: await db
				.select({ id: companies.id, name: companies.displayName })
				.from(companies)
				.where(eq(companies.slug, row.companyKey));
	const companyName = thread?.companyName ?? company?.name ?? row.companyKey;

	const llm = await deps.llm.forUser(sub);
	if (!llm) {
		await fail("No LLM Key: add one in Settings to run Company Research.");
		return;
	}
	const buckets = company
		? await deps.market.bucketsForCompany(db, company.id)
		: [];
	const openRoles = company
		? await countOpenRoles(db, company.id, deps.now)
		: 0;

	let markdown: string;
	try {
		markdown = await llm.complete({
			purpose: "research",
			system: RESEARCH_SYSTEM,
			user: researchUserMessage({
				company: companyName,
				role: thread?.roleTitle ?? null,
				level: thread?.level ?? null,
				buckets,
				openRoles,
			}),
			maxTokens: RESEARCH_MAX_TOKENS,
		});
	} catch (err) {
		if (!isLlmError(err)) {
			await fail("Company Research failed; try again later.");
			throw err;
		}
		log.warn("research call failed", {
			research_id: researchId,
			error_class: err.class,
		});
		await db.transaction(async (tx) => {
			if (err.stopsRun) await noteLlmError(tx, sub, err);
			await tx
				.update(companyResearch)
				.set({ state: "failed", error: err.message.slice(0, 2000) })
				.where(eq(companyResearch.id, researchId));
			if (keys.length > 0) await publishToUser(tx, sub, keys);
		});
		return;
	}
	await db.transaction(async (tx) => {
		await clearLlmError(tx, sub);
		await tx
			.update(companyResearch)
			.set({
				state: "done",
				report: finishReport(markdown),
				backend: llm.backend,
				model: llm.model,
				error: null,
			})
			.where(eq(companyResearch.id, researchId));
		if (keys.length > 0) await publishToUser(tx, sub, keys);
	});
}

async function countOpenRoles(
	db: Db,
	companyId: number,
	now: Date,
): Promise<number> {
	const [row] = await db
		.select({ n: countDistinct(roles.dedupKey) })
		.from(roles)
		.where(
			and(
				eq(roles.companyId, companyId),
				gt(roles.lastSeenAt, new Date(now.getTime() - OPEN_ROLE_MS)),
			),
		);
	return row?.n ?? 0;
}
