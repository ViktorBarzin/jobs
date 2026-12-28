/**
 * The Setup Interview (spec 002 contracts/interview.md): question cards,
 * answers, the proposal, the stored rounds, the LLM's answer and every
 * server function input. Pure zod, client-safe: the cards, the server, the
 * worker and the agent operations share these schemas and never redefine
 * them.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { MAX_TARGET_PLACES, placeId, placeView } from "#/lib/places";
import { MAX_BRIEF } from "./brief";
import { probeTopicsInput, probeTopicsShape } from "./probe-topics";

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

/**
 * The Probe Topics card (`interview.topics-card`): Jobs, not the model,
 * adds it to the first round that asks, so every interview asks it once.
 * The model reads the answer and proposes `profile.probeTopics`; the
 * proposal shows the full tick list, editable.
 */
export const TOPICS_QUESTION: Question = {
	id: "probe-topics",
	text: "Your Probe Reply always asks for the pay band. What else should it ask the recruiter about?",
	options: [
		{ label: "The level and location", recommended: true },
		{
			label: "Level, location, the team and who it reports to",
			recommended: false,
		},
		{
			label: "Level, location, interview steps and the AI tooling budget",
			recommended: false,
		},
		{ label: "Only the pay band", recommended: false },
	],
};

/** Whether an earlier round asked the Probe Topics card. */
export function topicsAsked(rounds: readonly Round[]): boolean {
	return rounds.some((r) =>
		r.questions.some((q) => q.id === TOPICS_QUESTION.id),
	);
}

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

const changedFields = {
	level: z.enum(LEVEL_SLUGS).optional(),
	floorGbp: z.number().min(0).max(10_000_000).optional(),
	stack: z.array(z.string()).max(30).optional(),
	/** `interview.topics-card`: the Probe Topics; checked by the numbers guard at Save. */
	probeTopics: probeTopicsShape.optional(),
};

/**
 * Profile fields the model proposes; an absent field stays as it is.
 * Target locations are names ("London", "Remote, United Kingdom"), which
 * the worker turns into Places before it stores the proposal.
 */
export const ProposedProfile = z.object({
	...changedFields,
	targetLocations: z.array(z.string().max(100)).max(10).optional(),
});
export type ProposedProfile = z.infer<typeof ProposedProfile>;

/** The stored proposal's Profile fields (`profile.location-search`: Places, with labels for the chips). */
export const ProposalProfile = z.object({
	...changedFields,
	targetPlaces: z.array(placeView).max(MAX_TARGET_PLACES).optional(),
});
export type ProposalProfile = z.infer<typeof ProposalProfile>;

/** Profile fields a Save changes; an absent field stays as it is. */
export const ProfileChanges = z.object({
	...changedFields,
	targetPlaces: z.array(placeId).max(MAX_TARGET_PLACES).optional(),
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
	profile: ProposalProfile,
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
		profile: ProposedProfile,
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

/** `saveInterview`: the edited proposal; the Probe Topics are normalised as a Profile save does. */
export const saveInterviewInput = z.object({
	id: z.uuid(),
	brief: z.string().trim().min(1).max(MAX_BRIEF),
	profile: ProfileChanges.extend({
		probeTopics: probeTopicsInput.optional(),
	}),
});
export type SaveInterviewInput = z.output<typeof saveInterviewInput>;

/** `startInterview`: reuses the open interview, else starts one; `no_llm` without a back end. */
export const startInterviewResult = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), id: z.uuid() }),
	z.object({ ok: z.literal(false), reason: z.literal("no_llm") }),
]);
export type StartInterviewResult = z.infer<typeof startInterviewResult>;

/** `answerRound`, `retryRound`, `abandonInterview`. */
export const interviewWriteResult = z.object({ ok: z.literal(true) });
export type InterviewWriteResult = z.infer<typeof interviewWriteResult>;

/**
 * `saveInterview`: saved, or an own Probe Topic line the numbers guard
 * refused, in which case nothing was saved and the interview stays
 * `proposed` (`profile.probe-topics`).
 */
export const saveInterviewResult = z.discriminatedUnion("ok", [
	interviewWriteResult,
	z.object({
		ok: z.literal(false),
		refused: z
			.array(z.object({ index: z.number(), message: z.string() }))
			.describe(
				"Own lines that state a money amount or a number near the User's pay or Floor; index is the line's place in profile.probeTopics.own.",
			),
	}),
]);
export type SaveInterviewResult = z.infer<typeof saveInterviewResult>;
