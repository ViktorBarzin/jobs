/**
 * The last LLM error a User's key gave (`llm.stop-on-auth-error`): written
 * when a run stops on it, cleared by the next call that works, shown in the
 * Inbox and Settings. The Admin has no `llm_keys` row, so the house model's
 * errors are not stored here.
 */
import { and, eq, isNotNull } from "drizzle-orm";

import { inboxKeys, llmKeyKeys, meKeys } from "#/lib/query-keys";
import { llmKeys } from "./db/schema.server";
import type { Tx } from "./db.server";
import type { LlmError } from "./externals/llm-error";
import { publishToUser } from "./publish.server";

const KEYS = [llmKeyKeys.all, inboxKeys.all, meKeys.all];

export async function noteLlmError(
	tx: Tx,
	sub: string,
	error: LlmError,
): Promise<void> {
	const updated = await tx
		.update(llmKeys)
		.set({
			lastErrorClass: error.class,
			lastError: error.message.slice(0, 2000),
			lastErrorAt: new Date(),
		})
		.where(eq(llmKeys.userSub, sub))
		.returning({ sub: llmKeys.userSub });
	if (updated.length > 0) await publishToUser(tx, sub, KEYS);
}

export async function clearLlmError(tx: Tx, sub: string): Promise<void> {
	const updated = await tx
		.update(llmKeys)
		.set({ lastErrorClass: null, lastError: null, lastErrorAt: null })
		.where(and(eq(llmKeys.userSub, sub), isNotNull(llmKeys.lastErrorClass)))
		.returning({ sub: llmKeys.userSub });
	if (updated.length > 0) await publishToUser(tx, sub, KEYS);
}
