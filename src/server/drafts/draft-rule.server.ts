/**
 * The Draft rule both Draft jobs share (contracts/jobs.md): `thread.process`
 * for new recruiter mail and `thread.draft` for a Draft the User asked for
 * (`draft.on-request`). `writeDraft` picks the Draft's kind and writes its
 * text, and records how it was made (`drafts.source`): the model's text, the
 * filled Probe Reply template, or a Follow-up's fixed text. `recentStop` and
 * `stopRun` are the LLM stop rule
 * (`llm.stop-on-auth-error`): a stop-class error is written to
 * `llm_keys.last_error*` and ends the User's run for STOPPED_RUN_MS.
 */
import { getLogger } from "@viktorbarzin/log";
import { and, eq, isNotNull } from "drizzle-orm";
import type { StatedPay } from "#/lib/pay";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import {
	DEFAULT_PROBE_TOPICS,
	PAY_BAND_TOPIC,
	PROBE_TOPICS,
	type ProbeTopics,
	parseStoredProbeTopics,
	probeTopicLines,
} from "#/lib/probe-topics";
import {
	type Draft,
	type DraftSource,
	drafts,
	type Fit,
	type FollowUpVariant,
	llmKeys,
	type MessageDirection,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import type { LlmError } from "../externals/llm-error";
import type { Llm } from "../externals/types";
import { toGbp } from "../fx.server";
import { noteLlmError } from "../llm-status.server";
import {
	chasesTopics,
	chooseVariant,
	defaultProbe,
	fillProbe,
	payTop,
	type ReplyNames,
} from "./compose";
import { writeFollowUp, writeProbe } from "./generate.server";
import { type GuardInput, guardDraft } from "./guard";
import type { RecruiterMail } from "./prompts.server";

const log = getLogger("jobs.drafts");

/** A stop-class LLM error noted this recently ends the User's run before another call. */
export const STOPPED_RUN_MS = 5 * 60 * 1000;
const STOP_CLASSES = ["auth", "payment", "rate_limit"];

/** The kind, variant and text of a Draft about to be stored, and how the text was made. */
export interface DraftText {
	kind: Draft["kind"];
	variant: FollowUpVariant | null;
	body: string;
	source: DraftSource;
}

export interface DraftRuleInput {
	/**
	 * `reply`: the Draft new mail gets. `decline`: the polite decline the
	 * User asked for.
	 */
	ask: "reply" | "decline";
	/**
	 * The User replied on the thread before: an `out` message, which a sent
	 * Draft writes and the legacy import brings for replies sent outside Jobs.
	 */
	sentBefore: boolean;
	fit: Fit | null;
	names: ReplyNames;
	guard: GuardInput;
	/** The recruiter message the Draft answers. */
	lastMessage: RecruiterMail;
	/**
	 * The recruiter's messages on the thread before `lastMessage`, oldest
	 * first (`earlierRecruiterMessages`): a chasing Follow-up skips the
	 * topics they answered (`draft.chase-topics`).
	 */
	earlierMessages: string[];
	threadId: string;
	/** The pay the recruiter stated on the thread so far, for the Follow-up's variant. */
	pay: StatedPay | null;
	/** The User's Profile row; null before it exists. */
	profile: DraftProfile | null;
	now: Date;
}

/** The Profile columns the Draft rule reads. `probeTopics` is the stored jsonb, parsed here. */
export interface DraftProfile {
	probeTemplate: string;
	probeTopics: unknown;
	brief: string | null;
	floorGbp: number | null;
}

/**
 * The variants of the Follow-ups sent on the thread: what the Follow-up
 * order and the chase rule count as asked before (`draft.followup-order`,
 * `draft.chase-topics`).
 */
async function sentFollowUps(
	db: Db | Tx,
	threadId: string,
): Promise<FollowUpVariant[]> {
	const rows = await db
		.select({ variant: drafts.variant })
		.from(drafts)
		.where(
			and(
				eq(drafts.threadId, threadId),
				eq(drafts.state, "sent"),
				isNotNull(drafts.variant),
			),
		);
	return rows.flatMap((r) => (r.variant ? [r.variant] : []));
}

const PAY_BAND_LABEL = PROBE_TOPICS.find((t) => t.id === PAY_BAND_TOPIC)?.label;

/**
 * The Probe Topics a Follow-up may chase: every line but the pay band,
 * which the Follow-up order asks for on its own.
 */
function chaseLines(topics: ProbeTopics): string[] {
	return probeTopicLines(topics).filter((line) => line !== PAY_BAND_LABEL);
}

/** A model's text is `model`, first answer or regenerated. */
function sourceOf(written: {
	source: "model" | "regenerated" | "template" | "fixed";
}): DraftSource {
	return written.source === "regenerated" ? "model" : written.source;
}

/**
 * The filled template: the User's own, or the default when the User's own
 * fails the numbers guard (`draft.topics-placeholder`, `draft.probe-refusals`).
 */
function filledProbe(
	template: string,
	names: ReplyNames,
	topics: ProbeTopics,
	guard: GuardInput,
): string {
	const own = fillProbe(template, names, topics);
	return guardDraft(own, guard).ok ? own : defaultProbe(names, topics);
}

/**
 * The Draft for a thread. On `reply`: a decline for a Not a fit thread
 * nothing was sent in (`fit.decline-draft`), a Probe Reply the model writes
 * from the recruiter's mail, the User's template, Probe Topics and Brief,
 * else the filled template (`draft.probe-model-written`,
 * `draft.probe-refusals`), for any other thread nothing was sent in, else
 * the Follow-up Reply the Follow-up order picks in code
 * (`draft.followup-order`), chasing unanswered Probe Topics when it may
 * (`draft.chase-topics`). On `decline`: the decline. An LlmError that stops
 * the run is thrown on.
 */
export async function writeDraft(
	db: Db | Tx,
	llm: Llm,
	input: DraftRuleInput,
): Promise<DraftText> {
	const { names, guard, profile } = input;
	if (
		input.ask === "decline" ||
		(!input.sentBefore && input.fit === "not_fit")
	) {
		const written = await writeFollowUp(
			llm,
			{ variant: "decline", names, lastMessage: input.lastMessage.bodyText },
			guard,
		);
		log.info("decline written", { source: written.source });
		return {
			kind: "decline",
			variant: "decline",
			body: written.body,
			source: sourceOf(written),
		};
	}
	const topics = profile
		? parseStoredProbeTopics(profile.probeTopics)
		: DEFAULT_PROBE_TOPICS;
	if (!input.sentBefore) {
		const template = profile?.probeTemplate ?? DEFAULT_PROBE_TEMPLATE;
		const written = await writeProbe(
			llm,
			{
				userFirstName: names.userFirstName,
				template,
				topics: probeTopicLines(topics),
				brief: profile?.brief ?? null,
				mail: input.lastMessage,
			},
			filledProbe(template, names, topics, guard),
			guard,
		);
		log.info("probe written", { source: written.source });
		return {
			kind: "probe",
			variant: null,
			body: written.body,
			source: sourceOf(written),
		};
	}
	const { pay } = input;
	const top = payTop(pay);
	const topGbp =
		top === null
			? null
			: await toGbp(db, top, pay?.currency ?? "GBP", input.now);
	const asked = await sentFollowUps(db, input.threadId);
	const variant = chooseVariant({
		pay,
		topGbp,
		floorGbp: profile?.floorGbp ?? null,
		sentBefore: asked,
	});
	const chase = chasesTopics(variant, asked);
	const written = await writeFollowUp(
		llm,
		{
			variant,
			names,
			lastMessage: input.lastMessage.bodyText,
			chaseTopics: chase ? chaseLines(topics) : undefined,
			earlierMessages: chase ? input.earlierMessages : undefined,
		},
		guard,
	);
	log.info("follow-up written", { variant, chase, source: written.source });
	return {
		kind: "follow_up",
		variant,
		body: written.body,
		source: sourceOf(written),
	};
}

/** The bodies of the thread's recruiter messages before `answered`, oldest first. */
export function earlierRecruiterMessages(
	messages: {
		id: string;
		direction: MessageDirection;
		at: Date;
		bodyText: string;
	}[],
	answered: { id: string; at: Date },
): string[] {
	return messages
		.filter(
			(m) =>
				m.direction === "in" &&
				m.id !== answered.id &&
				m.at.getTime() <= answered.at.getTime(),
		)
		.sort((a, b) => a.at.getTime() - b.at.getTime())
		.map((m) => m.bodyText);
}

/** The numbers guard's input: every recruiter message of the thread, and the User's pay and Floor. */
export function guardInputOf(
	messages: { direction: MessageDirection; bodyText: string }[],
	profile: { currentPayGbp: number | null; floorGbp: number | null } | null,
): GuardInput {
	return {
		recruiterText: messages
			.filter((m) => m.direction === "in")
			.map((m) => m.bodyText)
			.join("\n\n"),
		profile: {
			currentPayGbp: profile?.currentPayGbp ?? null,
			floorGbp: profile?.floorGbp ?? null,
		},
	};
}

/** The stored error of a stop-class LLM error noted in the last STOPPED_RUN_MS, else null. */
export async function recentStop(
	db: Db | Tx,
	sub: string,
): Promise<string | null> {
	const [key] = await db
		.select({
			cls: llmKeys.lastErrorClass,
			at: llmKeys.lastErrorAt,
			message: llmKeys.lastError,
		})
		.from(llmKeys)
		.where(eq(llmKeys.userSub, sub));
	if (
		key?.cls &&
		STOP_CLASSES.includes(key.cls) &&
		key.at &&
		Date.now() - key.at.getTime() < STOPPED_RUN_MS
	)
		return key.message ?? key.cls;
	return null;
}

/** Writes the error to the User's LLM Key and ends the job's run. */
export async function stopRun(
	db: Db,
	sub: string,
	error: LlmError,
	job: "thread.process" | "thread.draft",
): Promise<{ kind: "stopped"; error: string }> {
	await db.transaction(async (tx) => {
		await noteLlmError(tx, sub, error);
	});
	log.warn(`${job} stopped on an LLM error`, { class: error.class });
	return { kind: "stopped", error: error.message };
}
