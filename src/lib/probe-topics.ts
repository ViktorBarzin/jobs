/**
 * Probe Topics (`profile.probe-topics`, `draft.probe-asks-open`): what a
 * User's Probe Reply asks about. Ticks from a fixed catalogue of 12, in
 * catalogue order, plus up to 5 own lines. The pay band is always ticked.
 * Client-safe: Settings, the Setup Interview and the agent API share it.
 *
 * The numbers guard on own lines needs the User's pay and Floor, so it runs
 * on the server (`profile/probe-topics.server.ts`); the shape and limits
 * here are the same everywhere.
 */
import { z } from "zod";

/** The catalogue, in the order a Probe Reply lists the topics. Labels go into Drafts as written. */
export const PROBE_TOPICS = [
	{
		id: "pay_band",
		label: "the pay band for the level: base, bonus and equity",
	},
	{ id: "level", label: "the level" },
	{ id: "location", label: "location and the office or remote policy" },
	{ id: "reports_to", label: "who the role reports to" },
	{ id: "team", label: "the team and what it owns" },
	{
		id: "ai_tooling",
		label: "the AI tooling budget and which tools are allowed",
	},
	{ id: "interview_steps", label: "the interview steps and timeline" },
	{ id: "visa", label: "visa sponsorship and relocation support" },
	{ id: "on_call", label: "on-call expectations" },
	{ id: "learning_budget", label: "the learning and conference budget" },
	{ id: "leave_benefits", label: "pension, holiday and parental leave" },
	{ id: "sign_on_bonus", label: "any sign-on bonus" },
] as const;

export type ProbeTopicId = (typeof PROBE_TOPICS)[number]["id"];

export const PROBE_TOPIC_IDS = PROBE_TOPICS.map((t) => t.id) as [
	ProbeTopicId,
	...ProbeTopicId[],
];

/** Always ticked; Settings shows it ticked and disabled. */
export const PAY_BAND_TOPIC: ProbeTopicId = "pay_band";

export const MAX_OWN_TOPICS = 5;
export const MAX_OWN_TOPIC_CHARS = 200;

/** A User's Probe Topics, as stored in `profiles.probe_topics`. */
export interface ProbeTopics {
	/** Catalogue ids, in catalogue order, always with `pay_band`. */
	ticked: ProbeTopicId[];
	/** The User's own lines, trimmed, in the order given. */
	own: string[];
}

/** What a new User and every User before Probe Topics start with. */
export const DEFAULT_PROBE_TOPICS: ProbeTopics = {
	ticked: ["pay_band", "level", "location"],
	own: [],
};

export function isProbeTopicId(value: string): value is ProbeTopicId {
	return (PROBE_TOPIC_IDS as readonly string[]).includes(value);
}

/** Ticks in catalogue order, deduplicated, with the pay band added. */
function normaliseTicks(ids: readonly ProbeTopicId[]): ProbeTopicId[] {
	const set = new Set<ProbeTopicId>([PAY_BAND_TOPIC, ...ids]);
	return PROBE_TOPIC_IDS.filter((id) => set.has(id));
}

/**
 * The input a form or agent sends. Unticking the pay band is not an error:
 * it comes back ticked. An own line is trimmed; an empty one is dropped.
 * The numbers check on own lines is the server's (`validateProbeTopics`).
 */
export const probeTopicsInput = z
	.object({
		ticked: z.array(z.enum(PROBE_TOPIC_IDS)),
		own: z
			.array(
				z
					.string()
					.trim()
					.max(
						MAX_OWN_TOPIC_CHARS,
						`each own line is at most ${MAX_OWN_TOPIC_CHARS} characters`,
					),
			)
			.transform((lines) => lines.filter((line) => line !== ""))
			.pipe(
				z
					.array(z.string())
					.max(MAX_OWN_TOPICS, `at most ${MAX_OWN_TOPICS} own lines`),
			),
	})
	.transform(
		(value): ProbeTopics => ({
			ticked: normaliseTicks(value.ticked),
			own: value.own,
		}),
	);

export type ProbeTopicsInput = z.input<typeof probeTopicsInput>;

/**
 * Probe Topics as plain data, with no transform: what `getProfile` answers
 * and a Setup Interview proposal holds. A write still goes through
 * `probeTopicsInput`.
 */
export const probeTopicsShape = z.object({
	ticked: z.array(z.enum(PROBE_TOPIC_IDS)),
	own: z.array(z.string().max(MAX_OWN_TOPIC_CHARS)).max(MAX_OWN_TOPICS),
});

/** An own line the numbers guard refused; `index` is its place in `own`. */
export interface RefusedTopicLine {
	index: number;
	message: string;
}

/** A Profile write whose own lines the numbers guard refused; nothing was saved. */
export interface TopicsRefused {
	ok: false;
	refused: RefusedTopicLine[];
}

const stored = z.object({
	ticked: z.array(z.string()),
	own: z.array(z.string()),
});

/**
 * The stored column, read at the boundary: ids no longer in the catalogue
 * are dropped and the pay band is added, so a later catalogue change never
 * breaks a read. Anything unreadable is the default.
 */
export function parseStoredProbeTopics(value: unknown): ProbeTopics {
	const parsed = stored.safeParse(value);
	if (!parsed.success) return DEFAULT_PROBE_TOPICS;
	return {
		ticked: normaliseTicks(parsed.data.ticked.filter(isProbeTopicId)),
		own: parsed.data.own
			.map((line) => line.trim())
			.filter(Boolean)
			.slice(0, MAX_OWN_TOPICS),
	};
}

/** The label of each ticked topic in catalogue order, then each own line. */
export function probeTopicLines(topics: ProbeTopics): string[] {
	const ticked = new Set(normaliseTicks(topics.ticked));
	return [
		...PROBE_TOPICS.filter((t) => ticked.has(t.id)).map((t) => t.label),
		...topics.own,
	];
}

/** What `{topics}` becomes: one "- <line>" bullet per line of `probeTopicLines`. */
export function probeTopicBullets(topics: ProbeTopics): string {
	return probeTopicLines(topics)
		.map((line) => `- ${line}`)
		.join("\n");
}
