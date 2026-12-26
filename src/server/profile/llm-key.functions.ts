/**
 * LLM Key server functions (contracts/server-functions.md, "Account and
 * setup"). None returns the key (`mailbox.encrypted-credentials`); the key
 * check goes through `externals().llm`, the fixture fake under
 * FAKE_EXTERNALS=fixtures.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { requireUserSub } from "../me.server";
import {
	type LlmKeySummary,
	getLlmKey as load,
	deleteLlmKey as remove,
	type SaveLlmKeyResult,
	saveLlmKey as save,
} from "./llm-key.server";
import { recordDevMember } from "./profile.server";
import { llmKeyInput } from "./schemas";

export type { LlmKeySummary, SaveLlmKeyResult } from "./llm-key.server";

/** The caller's LLM Key without the key, or null (always null for the Admin). */
export const getLlmKey = createServerFn({ method: "GET" }).handler(
	async (): Promise<LlmKeySummary | null> => {
		const { user, sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		await recordDevMember(db, user, externals(db).clock.now());
		return load(db, sub);
	},
);

/** One test call, then the encrypted save; refused for the Admin. */
export const saveLlmKey = createServerFn({ method: "POST" })
	.validator(llmKeyInput)
	.handler(async ({ data }): Promise<SaveLlmKeyResult> => {
		const { user, sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		const world = externals(db);
		return save(
			db,
			{ llm: world.llm, now: () => world.clock.now() },
			{ sub, admin: user.admin },
			data,
		);
	});

export const deleteLlmKey = createServerFn({ method: "POST" }).handler(
	async (): Promise<{ ok: true }> => {
		const { sub } = await requireUserSub(getRequest());
		return remove(pool.getDb(), sub);
	},
);
