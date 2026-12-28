/**
 * The Draft rule both Draft jobs share (contracts/jobs.md): `thread.process`
 * for new recruiter mail and `thread.draft` for a Draft the User asked for
 * (`draft.on-request`). `writeDraft` picks the Draft's kind and writes its
 * text; `recentStop` and `stopRun` are the LLM stop rule
 * (`llm.stop-on-auth-error`): a stop-class error is written to
 * `llm_keys.last_error*` and ends the User's run for STOPPED_RUN_MS.
 */
import { getLogger } from "@viktorbarzin/log";
import { eq } from "drizzle-orm";
import { hasAmount, type StatedPay } from "#/lib/pay";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import {
	type Draft,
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
	chooseVariant,
	defaultProbe,
	fillProbe,
	payTop,
	type ReplyNames,
} from "./compose";
import { writeFollowUp } from "./generate.server";
import { type GuardInput, guardDraft } from "./guard";

const log = getLogger("jobs.drafts");

/** A stop-class LLM error noted this recently ends the User's run before another call. */
export const STOPPED_RUN_MS = 5 * 60 * 1000;
const STOP_CLASSES = ["auth", "payment", "rate_limit"];

/** The kind, variant and text of a Draft about to be stored. */
export interface DraftText {
	kind: Draft["kind"];
	variant: FollowUpVariant | null;
	body: string;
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
	lastMessage: string;
	/** The pay the recruiter stated, for the Follow-up's variant. */
	pay: StatedPay | null;
	probeTemplate: string | null;
	floorGbp: number | null;
	now: Date;
}

/**
 * The Draft for a thread. On `reply`: a decline for a Not a fit thread
 * nothing was sent in (`fit.decline-draft`), a Probe Reply from the User's
 * template for any other thread nothing was sent in, else a Follow-up Reply
 * whose variant the Floor picks in code (`draft.followup-by-floor`). On
 * `decline`: the decline. An LlmError that stops the run is thrown on.
 */
export async function writeDraft(
	db: Db | Tx,
	llm: Llm,
	input: DraftRuleInput,
): Promise<DraftText> {
	const { names, guard } = input;
	if (
		input.ask === "decline" ||
		(!input.sentBefore && input.fit === "not_fit")
	) {
		const written = await writeFollowUp(
			llm,
			{ variant: "decline", names, lastMessage: input.lastMessage },
			guard,
		);
		log.info("decline written", { source: written.source });
		return { kind: "decline", variant: "decline", body: written.body };
	}
	if (!input.sentBefore) {
		const own = fillProbe(input.probeTemplate ?? DEFAULT_PROBE_TEMPLATE, names);
		return {
			kind: "probe",
			variant: null,
			body: guardDraft(own, guard).ok ? own : defaultProbe(names),
		};
	}
	const { pay } = input;
	const top = payTop(pay);
	const topGbp =
		top === null
			? null
			: await toGbp(db, top, pay?.currency ?? "GBP", input.now);
	const variant = chooseVariant(topGbp, hasAmount(pay), input.floorGbp);
	const written = await writeFollowUp(
		llm,
		{ variant, names, lastMessage: input.lastMessage },
		guard,
	);
	log.info("follow-up written", { variant, source: written.source });
	return { kind: "follow_up", variant, body: written.body };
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
