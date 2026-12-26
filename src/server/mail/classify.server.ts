/**
 * Batched classification (research R12, contracts/llm.md): up to 20
 * messages per LLM call, each as sender, subject and the first 600
 * characters. A message is a recruiter message when `is_recruiter` and
 * `confidence >= 0.6` (`triage.recruiter-detect`). LlmError passes through
 * to the caller, which decides whether it stops the run.
 */
import type { RecruiterKind } from "../db/schema.server";
import type { Llm, RawMessage } from "../externals/types";
import {
	CLASSIFY_SYSTEM,
	type ClassifyItem,
	classifyOutput,
	classifyUserMessage,
} from "./prompts.server";

export const CLASSIFY_BATCH = 20;
export const RECRUITER_CONFIDENCE = 0.6;

export interface Classification {
	recruiter: boolean;
	kind: RecruiterKind | null;
	confidence: number;
}

/**
 * One LLM call for up to CLASSIFY_BATCH messages. The result has one entry
 * per message, in order. A message the model left out is null: undecided,
 * so it stays unseen and is read again next run.
 */
export async function classifyBatch(
	llm: Llm,
	messages: readonly RawMessage[],
): Promise<(Classification | null)[]> {
	if (messages.length === 0) return [];
	if (messages.length > CLASSIFY_BATCH)
		throw new Error(`classify takes at most ${CLASSIFY_BATCH} messages`);
	const items: ClassifyItem[] = messages.map((message, i) => ({
		i,
		fromName: message.from.name,
		fromAddress: message.from.address,
		subject: message.subject,
		text: message.text,
	}));
	const output = await llm.json({
		purpose: "classify",
		system: CLASSIFY_SYSTEM,
		user: classifyUserMessage(items),
		maxTokens: 60 * messages.length + 100,
		schema: classifyOutput,
	});
	const byIndex = new Map(output.items.map((item) => [item.i, item]));
	return messages.map((_, i) => {
		const item = byIndex.get(i);
		if (!item) return null;
		const recruiter =
			item.is_recruiter && item.confidence >= RECRUITER_CONFIDENCE;
		return {
			recruiter,
			kind: recruiter ? (item.kind ?? "agency") : null,
			confidence: item.confidence,
		};
	});
}
