/**
 * The test call before an LLM Key is saved (`llm.user-key`, research R5):
 * one `complete()` that asks for `{"ok":true}`. Any answer means the key,
 * the model and the base URL work; any LlmError refuses the key with the
 * provider's message. One attempt, never a retry (budget rule).
 */
import { isLlmError, type LlmError } from "../externals/llm-error";
import type { Llm, LlmRequest } from "../externals/types";

export const KEY_CHECK_REQUEST: LlmRequest = {
	purpose: "key_check",
	system:
		'You are checking that an API key works. Reply with exactly {"ok":true} and nothing else.',
	user: 'Reply with {"ok":true}.',
	// Room for reasoning models that think before a short answer.
	maxTokens: 64,
};

export type KeyCheck =
	| { ok: true; latencyMs: number }
	| { ok: false; error: LlmError; latencyMs: number };

export async function checkKey(llm: Llm): Promise<KeyCheck> {
	const started = performance.now();
	const latency = () => Math.max(0, Math.round(performance.now() - started));
	try {
		await llm.complete(KEY_CHECK_REQUEST);
		return { ok: true, latencyMs: latency() };
	} catch (err) {
		if (isLlmError(err)) return { ok: false, error: err, latencyMs: latency() };
		throw err;
	}
}
