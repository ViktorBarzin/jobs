/**
 * The LLM Key (`llm.user-key`): at most one per User, checked with one test
 * call before it is saved, stored AES-256-GCM encrypted
 * (`mailbox.encrypted-credentials`) and never returned. The Admin has none:
 * their calls use the house model (`llm.admin-house-model`). Deleting it
 * stops mail processing (`llm.no-key-no-mail`).
 */
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";

import { inboxKeys, llmKeyKeys, meKeys } from "#/lib/query-keys";
import { encryptSecret } from "../crypto.server";
import { type LlmKeyKind, llmKeys, llmUsage } from "../db/schema.server";
import type { Db } from "../db.server";
import type { Backend, LlmErrorClass, LlmProvider } from "../externals/types";
import { baseUrlProblem, normaliseBaseUrl } from "../llm/base-url.server";
import { checkKey } from "../llm/key-check.server";
import { llmKeyRef } from "../llm/provider.server";
import { publishToUser } from "../publish.server";
import type { LlmKeyValues } from "./schemas";

/** What Settings shows about a key; never the key itself. */
export interface LlmKeySummary {
	kind: LlmKeyKind;
	baseUrl: string | null;
	model: string;
	/** ISO 8601: the test call before saving. */
	checkedAt: string;
	/** The last error the key gave, shown until a call works (`llm.stop-on-auth-error`). */
	lastError: string | null;
	lastErrorClass: LlmErrorClass | null;
}

export type SaveLlmKeyResult =
	| { ok: true }
	| {
			ok: false;
			/** `base_url`: refused before any call. */
			errorClass: LlmErrorClass | "base_url";
			/** The provider's own message. */
			message: string;
	  };

const KEYS = [llmKeyKeys.all, meKeys.all, inboxKeys.all];

const ERROR_CLASSES: readonly LlmErrorClass[] = [
	"auth",
	"payment",
	"rate_limit",
	"transient",
	"bad_output",
];

function errorClassOf(value: string | null): LlmErrorClass | null {
	return ERROR_CLASSES.find((c) => c === value) ?? null;
}

export async function getLlmKey(
	db: Db,
	sub: string,
): Promise<LlmKeySummary | null> {
	const [row] = await db
		.select({
			kind: llmKeys.kind,
			baseUrl: llmKeys.baseUrl,
			model: llmKeys.model,
			checkedAt: llmKeys.checkedAt,
			lastError: llmKeys.lastError,
			lastErrorClass: llmKeys.lastErrorClass,
		})
		.from(llmKeys)
		.where(eq(llmKeys.userSub, sub));
	if (!row) return null;
	return {
		kind: row.kind,
		baseUrl: row.baseUrl,
		model: row.model,
		checkedAt: row.checkedAt.toISOString(),
		lastError: row.lastError,
		lastErrorClass: errorClassOf(row.lastErrorClass),
	};
}

export interface SaveLlmKeyDeps {
	llm: LlmProvider;
	now: () => Date;
}

export async function saveLlmKey(
	db: Db,
	deps: SaveLlmKeyDeps,
	user: { sub: string; admin: boolean },
	input: LlmKeyValues,
): Promise<SaveLlmKeyResult> {
	if (user.admin)
		throw new ApiError(
			403,
			"forbidden",
			"The Admin uses the house model and has no LLM Key.",
		);
	let backend: Backend;
	if (input.kind === "openai_compatible") {
		const problem = baseUrlProblem(input.baseUrl);
		if (problem) return { ok: false, errorClass: "base_url", message: problem };
		backend = {
			kind: "openai_compatible",
			baseUrl: normaliseBaseUrl(input.baseUrl),
			apiKey: input.apiKey,
			model: input.model,
		};
	} else
		backend = { kind: "anthropic", apiKey: input.apiKey, model: input.model };

	const check = await checkKey(deps.llm.forBackend(backend));
	const at = deps.now();
	const secret = check.ok
		? await encryptSecret(llmKeyRef(user.sub), input.apiKey)
		: null;

	await db.transaction(async (tx) => {
		await tx.insert(llmUsage).values({
			userSub: user.sub,
			purpose: "key_check",
			backend: backend.kind,
			model: input.model,
			ok: check.ok,
			errorClass: check.ok ? null : check.error.class,
			latencyMs: check.latencyMs,
			at,
		});
		if (!secret) return;
		const fields = {
			kind: backend.kind === "anthropic" ? "anthropic" : "openai_compatible",
			baseUrl: backend.kind === "openai_compatible" ? backend.baseUrl : null,
			model: input.model,
			secret,
			checkedAt: at,
			lastErrorClass: null,
			lastError: null,
			lastErrorAt: null,
		} as const;
		await tx
			.insert(llmKeys)
			.values({ userSub: user.sub, ...fields })
			.onConflictDoUpdate({ target: llmKeys.userSub, set: fields });
		await publishToUser(tx, user.sub, KEYS);
	});

	return check.ok
		? { ok: true }
		: {
				ok: false,
				errorClass: check.error.class,
				message: check.error.message,
			};
}

export async function deleteLlmKey(db: Db, sub: string): Promise<{ ok: true }> {
	await db.transaction(async (tx) => {
		const deleted = await tx
			.delete(llmKeys)
			.where(eq(llmKeys.userSub, sub))
			.returning({ sub: llmKeys.userSub });
		if (deleted.length > 0) await publishToUser(tx, sub, KEYS);
	});
	return { ok: true };
}
