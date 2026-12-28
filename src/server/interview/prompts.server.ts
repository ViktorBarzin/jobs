/**
 * The Setup Interview prompt (spec 002 contracts/interview.md): one `json()`
 * call per round. The input is the current Brief, the Profile (level,
 * target locations, stack; the Floor only when set) and every earlier round
 * with its answers. No mail ever goes in, so the request has no `<email>`
 * block. The call that would be round 5 adds "You must propose now" and
 * accepts only a proposal (`interview.rounds`). The first round that asks
 * gets the Probe Topics card from Jobs (`interview.topics-card`), so the
 * model asks one question fewer there and proposes the topics from its
 * answer.
 */

import {
	MAX_QUESTIONS,
	MAX_ROUNDS,
	type Round,
	TOPICS_QUESTION,
	topicsAsked,
} from "#/lib/interview";
import { LEVELS, levelName } from "#/lib/levels";
import { formatMoney } from "#/lib/pay";
import {
	MAX_OWN_TOPIC_CHARS,
	MAX_OWN_TOPICS,
	PROBE_TOPICS,
	type ProbeTopics,
	probeTopicLines,
} from "#/lib/probe-topics";

export const INTERVIEW_MAX_TOKENS = 2000;

/** The line the last allowed round adds. */
export const MUST_PROPOSE = "You must propose now.";

/** The line a round that gets the Probe Topics card adds. */
export const TOPICS_CARD_NOTE = `Jobs adds the Probe Topics card (id "${TOPICS_QUESTION.id}") to this round: ask at most ${MAX_QUESTIONS - 1} questions, none about Probe Topics.`;

export const INTERVIEW_SYSTEM = `You help a software engineer write their Brief: a short description, in their own voice, of the work they want. A tool uses it to judge each recruiter's offer as Fit, Maybe or Not a fit.
You run an interview in rounds. Each round, either ask more questions or make a proposal.
Ask short, concrete questions about: the roles and level they want, the companies or kinds of company, deal breakers, location and office policy, pay bars, and what counts as Fit, Maybe and Not a fit for them.
Each question follows from every earlier answer. Never ask again what an answer already settled. Ask at most ${MAX_QUESTIONS} questions in a round. Propose as soon as you know enough; at the latest in round ${MAX_ROUNDS}.
Each question has 2 to 4 options, each under 80 characters, and exactly one option has "recommended": true: the one you think fits this person best. The person may also answer in their own words.
Respond with one JSON object only, no prose, in one of two shapes:
{"kind":"questions","questions":[{"id":"short-id","text":"the question, under 200 characters","options":[{"label":"...","recommended":true},{"label":"...","recommended":false}]}]}
{"kind":"proposal","brief":"...","profile":{"level":"...","floorGbp":0,"targetLocations":["..."],"stack":["..."],"probeTopics":{"ticked":["pay_band","..."],"own":["..."]}}}
The proposal's brief is about 10 plain lines in the person's voice, first person, at most 2000 characters: roles, companies, pay bars, locations, deal breakers, and which offers are Fit, Maybe and Not a fit.
In profile, include only fields the answers settled; leave out the rest. level is one of ${LEVELS.map((l) => l.slug).join(", ")}. floorGbp is the lowest total yearly pay in GBP they would move for. targetLocations lists places by name: a city ("London"), a country ("Switzerland"), or remote work as "Remote, <country>" or "Remote, EU", "Remote, EMEA", "Remote, APAC", "Remote, anywhere". stack lists technologies, at most 30.
Probe Topics are what the person's first reply to a recruiter asks about. Jobs asks about them itself, in a card with id "${TOPICS_QUESTION.id}". From its answer, propose probeTopics: ticked lists ids from this catalogue, always with pay_band: ${PROBE_TOPICS.map((t) => `${t.id} (${t.label})`).join("; ")}. own lists at most ${MAX_OWN_TOPICS} topics the catalogue lacks, each under ${MAX_OWN_TOPIC_CHARS} characters, with no numbers about the person's pay.`;

export interface InterviewProfileInput {
	level: string | null;
	/** The target Places' labels. */
	targetLocations: string[];
	stack: string[];
	floorGbp: number | null;
	probeTopics: ProbeTopics;
}

export interface InterviewPromptInput {
	brief: string | null;
	profile: InterviewProfileInput;
	/** Every earlier round, each answered. */
	rounds: Round[];
}

function list(items: string[], separator = ", "): string {
	return items.length > 0 ? items.join(separator) : "not set";
}

function roundLines(round: Round, index: number): string[] {
	const lines = [`Round ${index + 1}:`];
	for (const question of round.questions) {
		lines.push(`Q (${question.id}): ${question.text}`);
		question.options.forEach((option, i) => {
			lines.push(
				`  ${i + 1}. ${option.label}${option.recommended ? " (recommended)" : ""}`,
			);
		});
		const answer = round.answers?.find((a) => a.questionId === question.id);
		const chosen =
			answer?.choice !== null && answer?.choice !== undefined
				? question.options[answer.choice]?.label
				: undefined;
		const parts = [
			chosen ? `chose "${chosen}"` : null,
			answer?.text ? `wrote "${answer.text}"` : null,
		].filter((part): part is string => part !== null);
		lines.push(`A: ${parts.length > 0 ? parts.join("; ") : "no answer"}`);
	}
	return lines;
}

/** The round this call makes: 1 for the first call. */
export function roundNumber(rounds: Round[]): number {
	return rounds.length + 1;
}

/** Whether this call must end with the proposal. */
export function mustPropose(rounds: Round[]): boolean {
	return roundNumber(rounds) >= MAX_ROUNDS;
}

/**
 * Whether this call's questions get the Probe Topics card: no earlier
 * round asked it and this one may still ask. Such a call accepts only
 * questions, so the card is never skipped by an early proposal.
 */
export function topicsCardDue(rounds: Round[]): boolean {
	return !topicsAsked(rounds) && !mustPropose(rounds);
}

/** The user message: the Brief, the Profile and every earlier round, as plain lines. */
export function interviewUserMessage(input: InterviewPromptInput): string {
	const { profile } = input;
	const lines = [
		`<round>${roundNumber(input.rounds)}</round> of at most ${MAX_ROUNDS}.`,
		"",
		"Current Brief:",
		input.brief ?? "none yet",
		"",
		"Profile:",
		`level: ${profile.level ? levelName(profile.level) : "not set"}`,
		// Place labels hold commas ("London, United Kingdom").
		`target locations: ${list(profile.targetLocations, " / ")}`,
		`stack: ${list(profile.stack)}`,
		`Probe Topics: ${probeTopicLines(profile.probeTopics).join("; ")}`,
		...(profile.floorGbp !== null
			? [`Floor (yearly total, private): ${formatMoney(profile.floorGbp)}`]
			: []),
		"",
		...(input.rounds.length > 0
			? ["Earlier rounds:", ...input.rounds.flatMap(roundLines)]
			: ["No earlier rounds."]),
		...(mustPropose(input.rounds) ? ["", MUST_PROPOSE] : []),
		...(topicsCardDue(input.rounds) ? ["", TOPICS_CARD_NOTE] : []),
	];
	return lines.join("\n");
}
