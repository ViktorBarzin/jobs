/**
 * The Setup Interview (spec 002 contracts/interview.md, data-model.md
 * `setup_interviews`):
 *
 *   [*] -> thinking -> asking -> thinking -> ... -> proposed -> saved
 *   thinking -> failed -> thinking (retry)
 *   asking | proposed | failed -> abandoned
 *
 * A User has at most one open interview (`interview.resume`); starting
 * again returns it. Every write publishes `interviewKeys.all` to the User
 * inside its transaction and sends `interview.round` through `{ tx }`, so
 * the job exists only if the write commits. `runInterviewRound` is that
 * job: one `json()` call, purpose `interview`, on the User's LLM back end
 * (the house model for the Admin). Only Save writes the Brief and Profile
 * (`interview.save`).
 */
import type { AuthUser } from "@viktorbarzin/auth";
import { getLogger } from "@viktorbarzin/log";
import { ApiError } from "@viktorbarzin/runtime";
import { and, eq, inArray, sql } from "drizzle-orm";

import { z } from "zod";

import {
	type AnswerRoundInput,
	type InterviewIdInput,
	InterviewLlmAnswer,
	type InterviewState,
	type InterviewView,
	type InterviewWriteResult,
	MAX_QUESTIONS,
	OPEN_INTERVIEW_STATES,
	type ProfileChanges,
	type ProposalProfile,
	type ProposedProfile,
	Question,
	type Round,
	type SaveInterviewInput,
	type SaveInterviewResult,
	type StartInterviewResult,
	TOPICS_QUESTION,
} from "#/lib/interview";
import { MAX_TARGET_PLACES } from "#/lib/places";
import {
	briefKeys,
	interviewKeys,
	jobsKeys,
	meKeys,
	profileKeys,
} from "#/lib/query-keys";
import {
	profiles,
	type SetupInterview,
	setupInterviews,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import { isLlmError } from "../externals/llm-error";
import type { LlmProvider } from "../externals/types";
import { QUEUES } from "../jobs/queues.server";
import type { JobSender } from "../jobs/send.server";
import { clearLlmError, noteLlmError } from "../llm-status.server";
import { loadMe } from "../me.server";
import { checkPlaceIds, resolvePlaceNames } from "../places/places.server";
import { writeBrief } from "../profile/brief.server";
import { topicsToStore } from "../profile/probe-topics.server";
import { getOrCreateProfile } from "../profile/profile.server";
import { publishToUser } from "../publish.server";
import {
	INTERVIEW_MAX_TOKENS,
	INTERVIEW_SYSTEM,
	interviewUserMessage,
	mustPropose,
	topicsCardDue,
} from "./prompts.server";

const log = getLogger("jobs.interview");

export interface InterviewDeps {
	db: Db;
	jobs: JobSender;
}

const OPEN = [...OPEN_INTERVIEW_STATES];

/** The states Abandon leaves (data-model: `asking | proposed | failed -> abandoned`). */
const ABANDONABLE: readonly InterviewState[] = ["asking", "proposed", "failed"];

/**
 * Only the `interview.round` job moves a row out of `thinking`, with
 * `retryLimit` 0. When the worker dies mid-round (a redeploy), the job
 * expires and the row would stay `thinking` for good. A `thinking` row
 * older than the job's expiry, plus a margin for pg-boss to mark the job
 * expired, lost its round: it reads as `failed` and the next write stores
 * that (`thinking -> failed`), so Retry and Abandon work again.
 */
const ROUND_LOST_MS =
	(QUEUES["interview.round"].expireInSeconds + 5 * 60) * 1000;
const ROUND_LOST_ERROR = "timeout: the round did not finish; try again.";

function roundLost(row: SetupInterview, now: Date): boolean {
	return (
		row.state === "thinking" &&
		now.getTime() - row.updatedAt.getTime() > ROUND_LOST_MS
	);
}

/** Sends the round job in `tx`; a refused send rolls the write back. */
async function sendRound(
	jobs: JobSender,
	tx: Tx,
	interviewId: string,
): Promise<void> {
	const id = await jobs.send("interview.round", { interviewId }, { tx });
	if (id === null)
		throw new ApiError(
			409,
			"conflict",
			"a round of this Setup Interview is still running; try again in a minute",
		);
}

function notFound(): ApiError {
	return new ApiError(404, "not_found", "no such Setup Interview");
}

function wrongState(row: SetupInterview, wanted: string): ApiError {
	return new ApiError(
		409,
		"conflict",
		`the Setup Interview is ${row.state}, not ${wanted}`,
	);
}

/** The view of one row: the current round's questions only while asking. */
export function interviewView(
	row: SetupInterview,
	now: Date = new Date(),
): InterviewView {
	if (roundLost(row, now))
		return interviewView({ ...row, state: "failed", error: ROUND_LOST_ERROR });
	const answered = row.rounds.filter((r) => r.answers !== null).length;
	const current = row.rounds.at(-1);
	return {
		id: row.id,
		state: row.state,
		round: answered + 1,
		questions:
			row.state === "asking" && current && current.answers === null
				? current.questions
				: [],
		proposal: row.proposal ?? null,
		error: row.error,
	};
}

/** The User's open interview, or null (`interview.resume`). */
export async function getInterview(
	db: Db | Tx,
	sub: string,
): Promise<InterviewView | null> {
	const [row] = await db
		.select()
		.from(setupInterviews)
		.where(
			and(
				eq(setupInterviews.userSub, sub),
				inArray(setupInterviews.state, OPEN),
			),
		);
	return row ? interviewView(row) : null;
}

/**
 * The User's row by id, locked; another User's id, or none, is 404. A
 * lost round is stored as `failed` first.
 */
async function lockOwn(
	tx: Tx,
	sub: string,
	id: string,
): Promise<SetupInterview> {
	const [row] = await tx
		.select()
		.from(setupInterviews)
		.where(and(eq(setupInterviews.id, id), eq(setupInterviews.userSub, sub)))
		.for("update");
	if (!row) throw notFound();
	if (!roundLost(row, new Date())) return row;
	const [failed] = await tx
		.update(setupInterviews)
		.set({ state: "failed", error: ROUND_LOST_ERROR, updatedAt: new Date() })
		.where(eq(setupInterviews.id, row.id))
		.returning();
	if (!failed) throw new Error("setup_interviews update returned nothing");
	return failed;
}

/**
 * Reuses the open interview; else inserts one in `thinking` and sends
 * `interview.round`. `no_llm` when the User has neither an LLM Key nor the
 * house model (`interview.needs-llm`).
 */
export async function startInterview(
	deps: InterviewDeps,
	user: Pick<AuthUser, "sub" | "username" | "admin">,
	source: string | null = null,
): Promise<StartInterviewResult> {
	const me = await loadMe(deps.db, user);
	if (me.llm === "none") return { ok: false, reason: "no_llm" };
	const sub = me.sub;
	return deps.db.transaction(async (tx) => {
		// One start at a time per User, so a double tap makes one interview.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext(${`interview:${sub}`}))`,
		);
		const [open] = await tx
			.select({ id: setupInterviews.id })
			.from(setupInterviews)
			.where(
				and(
					eq(setupInterviews.userSub, sub),
					inArray(setupInterviews.state, OPEN),
				),
			);
		if (open) return { ok: true, id: open.id } as const;
		const [row] = await tx
			.insert(setupInterviews)
			.values({ userSub: sub, state: "thinking" })
			.returning({ id: setupInterviews.id });
		if (!row) throw new Error("setup_interviews insert returned nothing");
		await sendRound(deps.jobs, tx, row.id);
		await publishToUser(tx, sub, [interviewKeys.all], source);
		return { ok: true, id: row.id } as const;
	});
}

/** Answers the current round, one answer per question card; `asking` to `thinking`. */
export async function answerRound(
	deps: InterviewDeps,
	sub: string,
	input: AnswerRoundInput,
	source: string | null = null,
): Promise<InterviewWriteResult> {
	return deps.db.transaction(async (tx) => {
		const row = await lockOwn(tx, sub, input.id);
		const current = row.rounds.at(-1);
		if (row.state !== "asking" || !current || current.answers !== null)
			throw wrongState(row, "asking");
		const ids = current.questions.map((q) => q.id);
		const given = input.answers.map((a) => a.questionId);
		if (
			given.length !== ids.length ||
			new Set(given).size !== given.length ||
			!given.every((id) => ids.includes(id))
		)
			throw new ApiError(
				400,
				"validation_error",
				"give one answer per question of the current round",
			);
		for (const answer of input.answers) {
			const question = current.questions.find(
				(q) => q.id === answer.questionId,
			);
			if (
				answer.choice !== null &&
				answer.choice >= (question?.options.length ?? 0)
			)
				throw new ApiError(
					400,
					"validation_error",
					`question ${answer.questionId} has no option ${answer.choice + 1}`,
				);
		}
		const rounds: Round[] = [
			...row.rounds.slice(0, -1),
			{ questions: current.questions, answers: input.answers },
		];
		await tx
			.update(setupInterviews)
			.set({ rounds, state: "thinking", error: null, updatedAt: new Date() })
			.where(eq(setupInterviews.id, row.id));
		await sendRound(deps.jobs, tx, row.id);
		await publishToUser(tx, sub, [interviewKeys.all], source);
		return { ok: true } as const;
	});
}

/** Runs a failed round again; `failed` to `thinking`. */
export async function retryRound(
	deps: InterviewDeps,
	sub: string,
	input: InterviewIdInput,
	source: string | null = null,
): Promise<InterviewWriteResult> {
	return deps.db.transaction(async (tx) => {
		const row = await lockOwn(tx, sub, input.id);
		if (row.state !== "failed") throw wrongState(row, "failed");
		await tx
			.update(setupInterviews)
			.set({ state: "thinking", error: null, updatedAt: new Date() })
			.where(eq(setupInterviews.id, row.id));
		await sendRound(deps.jobs, tx, row.id);
		await publishToUser(tx, sub, [interviewKeys.all], source);
		return { ok: true } as const;
	});
}

/**
 * The proposal as stored: the model's location names become Places
 * (`profile.location-search`); a name with no Place is left out. When none
 * has a Place the proposal has no target Places, so the proposal editor
 * shows and Save keeps the stored ones instead of clearing them.
 */
async function proposalProfile(
	db: Db,
	proposed: ProposedProfile,
): Promise<ProposalProfile> {
	const { targetLocations, ...rest } = proposed;
	const targetPlaces =
		targetLocations === undefined
			? []
			: (await resolvePlaceNames(db, targetLocations)).slice(
					0,
					MAX_TARGET_PLACES,
				);
	return { ...rest, ...(targetPlaces.length > 0 ? { targetPlaces } : {}) };
}

/** The Profile columns a proposal sets; an absent field stays as it is. */
function profileFields(changes: ProfileChanges) {
	return {
		...(changes.level === undefined ? {} : { level: changes.level }),
		...(changes.floorGbp === undefined ? {} : { floorGbp: changes.floorGbp }),
		...(changes.stack === undefined
			? {}
			: {
					stack: [
						...new Set(
							changes.stack.map((s) => s.trim().slice(0, 60)).filter(Boolean),
						),
					],
				}),
	};
}

/**
 * Saves the proposal as edited (`interview.save`): `profiles.brief` and
 * the given Profile fields, state `saved`. The interview must be
 * `proposed`. The Probe Topics pass the numbers guard against the pay and
 * Floor the save leaves stored, as a Profile save does; a refused own line
 * saves nothing and the interview stays `proposed`.
 */
export async function saveInterview(
	db: Db,
	sub: string,
	input: SaveInterviewInput,
	source: string | null = null,
): Promise<SaveInterviewResult> {
	return db.transaction(async (tx) => {
		const row = await lockOwn(tx, sub, input.id);
		if (row.state !== "proposed") throw wrongState(row, "proposed");
		const [numbers] = await tx
			.select({
				currentPayGbp: profiles.currentPayGbp,
				floorGbp: profiles.floorGbp,
			})
			.from(profiles)
			.where(eq(profiles.userSub, sub))
			.for("update");
		const { probeTopics, ...changes } = input.profile;
		const topics = await topicsToStore(tx, sub, probeTopics, {
			currentPayGbp: numbers?.currentPayGbp ?? null,
			floorGbp: changes.floorGbp ?? numbers?.floorGbp ?? null,
		});
		if (!topics.ok) return topics;
		await writeBrief(tx, sub, input.brief);
		const fields = {
			...profileFields(changes),
			...(changes.targetPlaces === undefined
				? {}
				: { targetPlaces: await checkPlaceIds(tx, changes.targetPlaces) }),
			...(probeTopics === undefined ? {} : { probeTopics: topics.topics }),
		};
		if (Object.keys(fields).length > 0)
			await tx
				.update(profiles)
				.set({ ...fields, updatedAt: new Date() })
				.where(eq(profiles.userSub, sub));
		await tx
			.update(setupInterviews)
			.set({ state: "saved", updatedAt: new Date() })
			.where(eq(setupInterviews.id, row.id));
		await publishToUser(
			tx,
			sub,
			[
				interviewKeys.all,
				briefKeys.all,
				profileKeys.all,
				meKeys.all,
				jobsKeys.all,
			],
			source,
		);
		return { ok: true } as const;
	});
}

/** Abandons the open interview; the Brief and Profile stay as they are. */
export async function abandonInterview(
	db: Db,
	sub: string,
	input: InterviewIdInput,
	source: string | null = null,
): Promise<InterviewWriteResult> {
	return db.transaction(async (tx) => {
		const row = await lockOwn(tx, sub, input.id);
		if (!ABANDONABLE.includes(row.state))
			throw wrongState(row, "asking, proposed or failed");
		await tx
			.update(setupInterviews)
			.set({ state: "abandoned", updatedAt: new Date() })
			.where(eq(setupInterviews.id, row.id));
		await publishToUser(tx, sub, [interviewKeys.all], source);
		return { ok: true } as const;
	});
}

/**
 * The model's answer in the round that gets the Probe Topics card
 * (`interview.topics-card`): questions only, none up to one fewer than the
 * cap, none with the card's id; the card may be the round's only question.
 */
const QUESTIONS_BEFORE_TOPICS_CARD = z.object({
	kind: z.literal("questions"),
	questions: z
		.array(Question)
		.max(MAX_QUESTIONS - 1)
		.refine((qs) => qs.every((q) => q.id !== TOPICS_QUESTION.id), {
			message: `"${TOPICS_QUESTION.id}" is the card Jobs adds`,
		}),
});

export interface RunRoundDeps {
	db: Db;
	llm: LlmProvider;
}

/**
 * `interview.round`: only in `thinking`. One `json()` call; questions go
 * to `asking`, a proposal to `proposed`, an LLM error to `failed` with its
 * class and message. The last allowed round accepts only a proposal.
 */
export async function runInterviewRound(
	deps: RunRoundDeps,
	interviewId: string,
): Promise<void> {
	const { db } = deps;
	const [row] = await db
		.select()
		.from(setupInterviews)
		.where(
			and(
				eq(setupInterviews.id, interviewId),
				eq(setupInterviews.state, "thinking"),
			),
		);
	if (!row) return;
	const sub = row.userSub;

	/** Writes the outcome only while the row is still `thinking`. */
	async function finish(
		set: Partial<typeof setupInterviews.$inferInsert>,
		extra?: (tx: Tx) => Promise<void>,
	): Promise<void> {
		await db.transaction(async (tx) => {
			if (extra) await extra(tx);
			await tx
				.update(setupInterviews)
				.set({ ...set, updatedAt: new Date() })
				.where(
					and(
						eq(setupInterviews.id, interviewId),
						eq(setupInterviews.state, "thinking"),
					),
				);
			await publishToUser(tx, sub, [interviewKeys.all]);
		});
	}

	const llm = await deps.llm.forUser(sub);
	if (!llm) {
		await finish({
			state: "failed",
			error: "no_llm: add an LLM Key in Settings to run the Setup Interview.",
		});
		return;
	}
	const profile = await getOrCreateProfile(db, sub);
	const [stored] = await db
		.select({ brief: profiles.brief })
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	const rounds = row.rounds;
	const request = {
		purpose: "interview" as const,
		system: INTERVIEW_SYSTEM,
		user: interviewUserMessage({
			brief: stored?.brief ?? null,
			profile: {
				level: profile.level,
				targetLocations: profile.targetPlaces.map((p) => p.label),
				stack: profile.stack,
				floorGbp: profile.floorGbp,
				probeTopics: profile.probeTopics,
			},
			rounds,
		}),
		maxTokens: INTERVIEW_MAX_TOKENS,
	};

	const withTopicsCard = topicsCardDue(rounds);
	let answer: InterviewLlmAnswer;
	try {
		// The last allowed round accepts only the proposal (`interview.rounds`);
		// the round that gets the Probe Topics card only questions.
		answer = mustPropose(rounds)
			? await llm.json({ ...request, schema: InterviewLlmAnswer.options[1] })
			: withTopicsCard
				? await llm.json({ ...request, schema: QUESTIONS_BEFORE_TOPICS_CARD })
				: await llm.json({ ...request, schema: InterviewLlmAnswer });
	} catch (err) {
		if (!isLlmError(err)) {
			await finish({
				state: "failed",
				error: "internal: the round failed; try again.",
			});
			throw err;
		}
		log.warn("interview round failed", {
			interview_id: interviewId,
			error_class: err.class,
		});
		await finish(
			{
				state: "failed",
				error: `${err.class}: ${err.message}`.slice(0, 2000),
			},
			async (tx) => {
				if (err.stopsRun) await noteLlmError(tx, sub, err);
			},
		);
		return;
	}
	if (answer.kind === "questions")
		await finish(
			{
				state: "asking",
				error: null,
				rounds: [
					...rounds,
					{
						questions: withTopicsCard
							? [...answer.questions, TOPICS_QUESTION]
							: answer.questions,
						answers: null,
					},
				],
			},
			(tx) => clearLlmError(tx, sub),
		);
	else
		await finish(
			{
				state: "proposed",
				error: null,
				proposal: {
					brief: answer.brief,
					profile: await proposalProfile(db, answer.profile),
				},
			},
			(tx) => clearLlmError(tx, sub),
		);
}
