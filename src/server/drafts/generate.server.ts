/**
 * The LLM steps of `thread.process`: extraction (with the Fit when a Brief
 * is given), the Probe Reply (`draft.probe-model-written`), and the
 * Follow-up Reply, whose `decline` variant also writes the decline Draft of
 * a Not a fit thread (spec 002 `fit.decline-draft`). Each written text must
 * pass its checks: the numbers guard and the style rules
 * (`draft.formal-style`) for a Follow-up, the Probe refusals
 * (`draft.probe-refusals`) for a Probe Reply. It gets one regeneration,
 * then falls back: a Follow-up to the fixed text of its variant
 * (contracts/llm.md, "Numbers guard"), a Probe Reply to the filled
 * template. An LlmError that stops the run is thrown on; any other leaves
 * the fallback, so the User still has a Draft.
 */
import { getLogger } from "@viktorbarzin/log";

import type { FollowUpVariant } from "../db/schema.server";
import { isLlmError } from "../externals/llm-error";
import type { Llm } from "../externals/types";
import { fixedFollowUp, probeRefusals, type ReplyNames } from "./compose";
import { type Extracted, extractSchema, normaliseExtract } from "./extract";
import { type GuardInput, guardDraft, styleProblems } from "./guard";
import {
	type ExtractPromptInput,
	extractSystem,
	extractUser,
	type FitProfile,
	FOLLOW_UP_SYSTEM,
	followUpUser,
	PROBE_SYSTEM,
	type ProbePromptInput,
	probeUser,
} from "./prompts.server";

const log = getLogger("jobs.drafts");

/**
 * One extract call. With `fit`, the request carries the Brief and the
 * Profile facts and the answer keeps its Fit; without it any Fit the model
 * volunteers is dropped, so a thread gets one only from a Brief.
 */
export async function extractMessage(
	llm: Llm,
	message: ExtractPromptInput,
	fit?: { brief: string; profile: FitProfile },
): Promise<Extracted> {
	const answer = await llm.json({
		purpose: "extract",
		system: extractSystem(fit !== undefined),
		user: extractUser(message, fit),
		maxTokens: 1200,
		schema: extractSchema,
	});
	const extracted = normaliseExtract(answer);
	return fit ? extracted : { ...extracted, fit: null, fitReason: null };
}

/** How the stored text came about; kept for logs and tests. */
export type FollowUpSource = "model" | "regenerated" | "fixed";

export interface FollowUpResult {
	body: string;
	source: FollowUpSource;
}

/** How a Probe Reply's text came about: the model's, or the filled template. */
export type ProbeSource = "model" | "regenerated" | "template";

export interface ProbeResult {
	body: string;
	source: ProbeSource;
}

/**
 * Why a Follow-up Reply is refused: the style problems by name, which hold
 * no number about the User, and a general line for the numbers guard, whose
 * findings may quote the User's pay or Floor (`draft.no-user-numbers`).
 */
function followUpRefusals(text: string, guard: GuardInput): string[] {
	const reasons = styleProblems(text);
	if (!guardDraft(text, guard).ok) reasons.push("it stated a number");
	return reasons;
}

function retryNote(reasons: readonly string[]): string {
	return `Your previous reply broke the rules (${reasons.join("; ")}). Write it again within the rules.`;
}

/**
 * One generated Draft text: the model's answer, else one regeneration told
 * why the first was refused. Null when both are refused, or when an LlmError
 * that does not stop the run ends the call, so the caller uses its fallback.
 * An LlmError that stops the run, or any other error, is thrown on.
 */
async function writeChecked(
	llm: Llm,
	request: {
		purpose: "follow_up" | "probe";
		system: string;
		user: (retryNote: string | undefined) => string;
		maxTokens: number;
	},
	refusals: (text: string) => string[],
	context: Record<string, unknown>,
): Promise<{ body: string; source: "model" | "regenerated" } | null> {
	try {
		let note: string | undefined;
		for (const source of ["model", "regenerated"] as const) {
			const text = (
				await llm.complete({
					purpose: request.purpose,
					system: request.system,
					user: request.user(note),
					maxTokens: request.maxTokens,
				})
			).trim();
			const reasons = refusals(text);
			if (reasons.length === 0) return { body: text, source };
			note = retryNote(reasons);
		}
	} catch (err) {
		if (!isLlmError(err) || err.stopsRun) throw err;
		log.warn(`${request.purpose} generation failed; using the fallback`, {
			...context,
			error: err instanceof Error ? err.message : String(err),
		});
	}
	return null;
}

export async function writeFollowUp(
	llm: Llm,
	input: {
		variant: FollowUpVariant;
		names: ReplyNames;
		lastMessage: string;
		/** Probe Topics to ask about again if unanswered; only when the variant may chase (`draft.chase-topics`). */
		chaseTopics?: readonly string[];
		/** The recruiter's earlier messages on the thread, oldest first; sent only with `chaseTopics`. */
		earlierMessages?: readonly string[];
	},
	guard: GuardInput,
): Promise<FollowUpResult> {
	const prompt = {
		variant: input.variant,
		...input.names,
		lastMessage: input.lastMessage,
		chaseTopics: input.chaseTopics,
		earlierMessages: input.earlierMessages,
	};
	const written = await writeChecked(
		llm,
		{
			purpose: "follow_up",
			system: FOLLOW_UP_SYSTEM,
			user: (note) => followUpUser({ ...prompt, retryNote: note }),
			maxTokens: 400,
		},
		(text) => followUpRefusals(text, guard),
		{ variant: input.variant },
	);
	return (
		written ?? {
			body: fixedFollowUp(input.variant, input.names),
			source: "fixed",
		}
	);
}

/**
 * The model-written Probe Reply (`draft.probe-model-written`): one call,
 * one regeneration with the reasons, as for a Follow-up Reply. Refused
 * (`draft.probe-refusals`, `probeRefusals`) twice, or a call that fails
 * without stopping the run, leaves `fallback`, the filled template.
 */
export async function writeProbe(
	llm: Llm,
	prompt: ProbePromptInput,
	fallback: string,
	guard: GuardInput,
): Promise<ProbeResult> {
	const written = await writeChecked(
		llm,
		{
			purpose: "probe",
			system: PROBE_SYSTEM,
			user: (note) => probeUser({ ...prompt, retryNote: note }),
			maxTokens: 700,
		},
		(text) => probeRefusals(text, guard, prompt),
		{},
	);
	return written ?? { body: fallback, source: "template" };
}
