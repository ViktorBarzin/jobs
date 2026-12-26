/**
 * The two LLM steps of `thread.process`: extraction, and the Follow-up
 * Reply. The Follow-up passes the numbers guard and the style rules, gets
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
	EXTRACT_SYSTEM,
	extractUser,
	FOLLOW_UP_SYSTEM,
	followUpUser,
} from "./prompts.server";

const log = getLogger("jobs.drafts");

export async function extractMessage(
	llm: Llm,
	message: {
		fromName: string;
		fromAddr: string;
		subject: string;
		bodyText: string;
	},
): Promise<Extracted> {
	const answer = await llm.json({
		purpose: "extract",
		system: EXTRACT_SYSTEM,
		user: extractUser(message),
		maxTokens: 1200,
		schema: extractSchema,
	});
	return normaliseExtract(answer);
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

const RETRY_NOTE =
	"Your previous reply broke the rules: it stated a number, used a banned phrase or a placeholder, or ran long. Write it again within the rules.";

export async function writeFollowUp(
	llm: Llm,
	input: {
		variant: FollowUpVariant;
		names: ReplyNames;
		lastMessage: string;
	},
	guard: GuardInput,
): Promise<FollowUpResult> {
	const prompt = {
		variant: input.variant,
		...input.names,
		lastMessage: input.lastMessage,
	};
	try {
		for (const source of ["model", "regenerated"] as const) {
			const text = (
				await llm.complete({
					purpose: "follow_up",
					system: FOLLOW_UP_SYSTEM,
					user: followUpUser(
						source === "model" ? prompt : { ...prompt, retryNote: RETRY_NOTE },
					),
					maxTokens: 400,
				})
			).trim();
			if (usable(text, guard)) return { body: text, source };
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
