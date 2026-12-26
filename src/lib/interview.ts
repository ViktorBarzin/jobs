/**
 * The Setup Interview (spec 002 contracts/interview.md): question cards,
 * answers, the proposal, the stored rounds, the LLM's answer and every
 * server function input. Pure zod, client-safe: the cards, the server, the
 * worker and the agent operations share these schemas and never redefine
 * them.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { MAX_BRIEF } from "./brief";

/** Round 5 at the latest ends with a proposal (`interview.rounds`). */
export const MAX_ROUNDS = 5;
export const MAX_QUESTIONS = 5;

export const Question = z
	.object({
		id: z.string().max(40),
		text: z.string().max(200),
		options: z
			.array(z.object({ label: z.string().max(80), recommended: z.boolean() }))
			.min(2)
			.max(4)
			.refine((o) => o.filter((x) => x.recommended).length === 1, {
				message: "exactly one option is recommended",
			}),
	})
	.describe("A question card: 2 to 4 options, exactly one Recommended.");
export type Question = z.infer<typeof Question>;

/** One answer per question: an option index, free text, or both. */
export const Answer = z
	.object({
		questionId: z.string().max(40),
		choice: z.number().int().min(0).max(3).nullable(),
		text: z.string().max(500).nullable(),
	})
	.refine((a) => a.choice !== null || Boolean(a.text), {
		message: "pick an option or write an answer",
	});
export type Answer = z.infer<typeof Answer>;

/** Profile fields a proposal may change; an absent field stays as it is. */
export const ProfileChanges = z.object({
	level: z.enum(LEVEL_SLUGS).optional(),
	floorGbp: z.number().min(0).max(10_000_000).optional(),
	targetLocations: z.array(z.string()).max(10).optional(),
	stack: z.array(z.string()).max(30).optional(),
});
export type ProfileChanges = z.infer<typeof ProfileChanges>;

/** One stored round (`setup_interviews.rounds`): `answers` is null while the User has not answered. */
export const Round = z.object({
	questions: z.array(Question),
	answers: z.array(Answer).nullable(),
});
export type Round = z.infer<typeof Round>;

/** `setup_interviews.proposal`. */
export const Proposal = z.object({
	brief: z.string().max(MAX_BRIEF),
	profile: ProfileChanges,
});
export type Proposal = z.infer<typeof Proposal>;

export const INTERVIEW_STATES = [
	"thinking",
	"asking",
	"proposed",
	"failed",
	"saved",
	"abandoned",
] as const;
export const InterviewState = z.enum(INTERVIEW_STATES);
export type InterviewState = z.infer<typeof InterviewState>;

/** At most one interview per User is in one of these (`interview.resume`). */
export const OPEN_INTERVIEW_STATES = [
	"asking",
	"thinking",
	"proposed",
	"failed",
] as const satisfies readonly InterviewState[];
export type OpenInterviewState = (typeof OPEN_INTERVIEW_STATES)[number];

/** `getInterview`'s answer for the open interview; the function answers null when there is none. */
export const InterviewView = z.object({
	id: z.uuid(),
	state: InterviewState,
	/** 1-based: the round being asked or thought about. */
	round: z.number().int().min(1),
	/** The current round's questions while `asking`; else empty. */
	questions: z.array(Question),
	proposal: Proposal.nullable(),
	/** LLM error class and message while `failed`. */
	error: z.string().nullable(),
});
export type InterviewView = z.infer<typeof InterviewView>;

/** The LLM's answer to one round: more questions, or the proposal. */
export const InterviewLlmAnswer = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("questions"),
		questions: z.array(Question).min(1).max(MAX_QUESTIONS),
	}),
	z.object({
		kind: z.literal("proposal"),
		brief: z.string().max(MAX_BRIEF),
		profile: ProfileChanges,
	}),
]);
export type InterviewLlmAnswer = z.infer<typeof InterviewLlmAnswer>;

// ---------------------------------------------------------------------------
// Server function inputs and results

export const interviewIdInput = z.object({ id: z.uuid() });
export type InterviewIdInput = z.infer<typeof interviewIdInput>;

/** `answerRound`: one answer per question of the current round. */
export const answerRoundInput = z.object({
	id: z.uuid(),
	answers: z.array(Answer).min(1).max(MAX_QUESTIONS),
});
export type AnswerRoundInput = z.infer<typeof answerRoundInput>;

/** `saveInterview`: the edited proposal. */
export const saveInterviewInput = z.object({
	id: z.uuid(),
	brief: z.string().trim().min(1).max(MAX_BRIEF),
	profile: ProfileChanges,
});
export type SaveInterviewInput = z.infer<typeof saveInterviewInput>;

/** `startInterview`: reuses the open interview, else starts one; `no_llm` without a back end. */
export const startInterviewResult = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), id: z.uuid() }),
	z.object({ ok: z.literal(false), reason: z.literal("no_llm") }),
]);
export type StartInterviewResult = z.infer<typeof startInterviewResult>;

/** `answerRound`, `retryRound`, `saveInterview`, `abandonInterview`. */
export const interviewWriteResult = z.object({ ok: z.literal(true) });
export type InterviewWriteResult = z.infer<typeof interviewWriteResult>;
