/**
 * The LLM steps of `thread.process`: extraction (with the Fit when a Brief
 * is given), and the Follow-up Reply, whose `decline` variant also writes
 * the decline Draft of a Not a fit thread (spec 002 `fit.decline-draft`).
 * The Follow-up passes the numbers guard and the style rules
 * (`draft.formal-style`), gets
 * one regeneration, then falls back to the fixed text of its variant
 * (contracts/llm.md, "Numbers guard"). An LlmError that stops the run is
 * thrown on; any other leaves the fixed text, so the User still has a Draft.
 */
import { getLogger } from "@viktorbarzin/log";

import type { FollowUpVariant } from "../db/schema.server";
import { isLlmError } from "../externals/llm-error";
import type { Llm } from "../externals/types";
import { fixedFollowUp, type ReplyNames } from "./compose";
import { type Extracted, extractSchema, normaliseExtract } from "./extract";
import { type GuardInput, guardDraft, styleProblems } from "./guard";
import {
	type ExtractPromptInput,
	extractSystem,
	extractUser,
	type FitProfile,
	FOLLOW_UP_SYSTEM,
	followUpUser,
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

function usable(text: string, guard: GuardInput): boolean {
	return guardDraft(text, guard).ok && styleProblems(text).length === 0;
}

/**
 * Why the first answer was refused: the style problems by name, which hold
 * no number about the User, and a general line for the numbers guard, whose
 * findings may quote the User's pay or Floor (`draft.no-user-numbers`).
 */
function retryNote(text: string, guard: GuardInput): string {
	const reasons = styleProblems(text);
	if (!guardDraft(text, guard).ok) reasons.push("it stated a number");
	return `Your previous reply broke the rules (${reasons.join("; ")}). Write it again within the rules.`;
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
	try {
		let refused: string | null = null;
		for (const source of ["model", "regenerated"] as const) {
			const text = (
				await llm.complete({
					purpose: "follow_up",
					system: FOLLOW_UP_SYSTEM,
					user: followUpUser(
						refused === null
							? prompt
							: { ...prompt, retryNote: retryNote(refused, guard) },
					),
					maxTokens: 400,
				})
			).trim();
			if (usable(text, guard)) return { body: text, source };
			refused = text;
		}
	} catch (err) {
		if (!isLlmError(err) || err.stopsRun) throw err;
		log.warn("follow-up generation failed; using the fixed text", {
			variant: input.variant,
			error: err instanceof Error ? err.message : String(err),
		});
	}
	return { body: fixedFollowUp(input.variant, input.names), source: "fixed" };
}
