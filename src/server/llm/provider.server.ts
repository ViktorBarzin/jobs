/**
 * The real LLM provider that `externals()` hands out outside fake mode
 * (contracts/llm.md). `forUser` picks the back end: the house model when
 * `member_checks.admin` is true for the `sub` (`llm.admin-house-model`), the
 * User's decrypted LLM Key otherwise (`llm.user-key`), null when neither
 * (`llm.no-key-no-mail`). Every call a User makes writes one `llm_usage`
 * row; `forBackend` (the key check) writes none, its caller does.
 */
import { getLogger } from "@viktorbarzin/log";
import { eq } from "drizzle-orm";

import { decryptSecret } from "../crypto.server";
import { llmKeys, llmUsage, memberChecks } from "../db/schema.server";
import type { Db } from "../db.server";
import { claudeAgent } from "../env.server";
import type { Backend, Clock, LlmProvider } from "../externals/types";
import { dnsResolver, type HostResolver } from "../mail/hosts.server";
import { createLlm, type Fetch, type UsageRecord } from "./adapter.server";

const log = getLogger("jobs.llm");

export interface LlmProviderDeps {
	db: Db;
	clock: Clock;
	/** Defaults to the global fetch. */
	fetch?: Fetch;
	/** Resolves a User's base URL before each call; defaults to the system resolver. */
	resolver?: HostResolver;
	/** claude-agent-service's restricted pod; defaults to CLAUDE_AGENT_URL and CLAUDE_AGENT_TOKEN. */
	house?: { url: string; token: string } | null;
}

/** The AAD of an LLM Key: `llm_keys:secret:<sub>:<sub>` (research R6). */
export function llmKeyRef(sub: string) {
	return {
		table: "llm_keys",
		column: "secret",
		rowId: sub,
		userSub: sub,
	} as const;
}

/** The back end a stored LLM Key names. */
export function backendOfKey(
	key: { kind: string; baseUrl: string | null; model: string },
	apiKey: string,
): Backend {
	if (key.kind === "anthropic")
		return { kind: "anthropic", apiKey, model: key.model };
	if (key.kind === "openai_compatible" && key.baseUrl)
		return {
			kind: "openai_compatible",
			baseUrl: key.baseUrl,
			apiKey,
			model: key.model,
		};
	throw new Error(`llm_keys row of kind ${key.kind} has no usable back end`);
}

export function createLlmProvider(deps: LlmProviderDeps): LlmProvider {
	const fetcher: Fetch = deps.fetch ?? ((url, init) => fetch(url, init));
	const resolver = deps.resolver ?? dnsResolver;

	function usageWriter(sub: string) {
		return async (usage: UsageRecord): Promise<void> => {
			try {
				await deps.db.insert(llmUsage).values({ userSub: sub, ...usage });
			} catch (err) {
				// The call itself worked or failed on its own; a lost usage row is not the User's problem.
				log.warn("could not write llm_usage", {
					"error.message": err instanceof Error ? err.message : String(err),
				});
			}
		};
	}

	function house(): Backend {
		const config = deps.house === undefined ? claudeAgent() : deps.house;
		if (!config)
			throw new Error(
				"the Admin's house model needs CLAUDE_AGENT_URL and CLAUDE_AGENT_TOKEN",
			);
		return { kind: "house", url: config.url, token: config.token };
	}

	return {
		forBackend: (backend) =>
			createLlm(backend, {
				fetch: fetcher,
				resolver,
				clock: deps.clock,
				recordUsage: null,
			}),
		async forUser(sub) {
			const [check] = await deps.db
				.select({ admin: memberChecks.admin })
				.from(memberChecks)
				.where(eq(memberChecks.sub, sub));
			let backend: Backend;
			if (check?.admin) backend = house();
			else {
				const [key] = await deps.db
					.select()
					.from(llmKeys)
					.where(eq(llmKeys.userSub, sub));
				if (!key) return null;
				const apiKey = await decryptSecret(llmKeyRef(sub), key.secret);
				backend = backendOfKey(key, apiKey);
			}
			return createLlm(backend, {
				fetch: fetcher,
				resolver,
				clock: deps.clock,
				recordUsage: usageWriter(sub),
			});
		},
	};
}
