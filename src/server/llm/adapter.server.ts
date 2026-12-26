/**
 * One Llm for one back end (contracts/llm.md): one HTTP attempt per call,
 * errors classed as LlmError, `json()` with one schema retry, and one usage
 * record per HTTP call. The house back end runs one call at a time per
 * process (research R4).
 */
import type { z } from "zod";

import { LlmError } from "../externals/llm-error";
import type {
	Backend,
	BackendKind,
	Clock,
	Llm,
	LlmErrorClass,
	LlmRequest,
	Purpose,
} from "../externals/types";
import type { HostResolver } from "../mail/hosts.server";
import { resolvedBaseUrlProblem } from "./base-url.server";
import { classifyHttpError, networkError } from "./errors.server";
import { parseJsonReply, retryNote, withJsonInstruction } from "./json.server";
import { buildRequest, HOUSE_MODELS } from "./requests.server";
import { Semaphore } from "./semaphore";

/** The part of `fetch` the adapter uses; tests pass a fake over saved answers. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface UsageRecord {
	purpose: Purpose;
	backend: BackendKind;
	model: string;
	ok: boolean;
	errorClass: LlmErrorClass | null;
	latencyMs: number;
	at: Date;
}

export interface AdapterDeps {
	fetch: Fetch;
	clock: Clock;
	/** One record per HTTP call; null for a key under test (the caller records that one). */
	recordUsage: ((usage: UsageRecord) => Promise<void>) | null;
	/** Resolves a User's base URL before each call, so it cannot reach a private address. */
	resolver: HostResolver;
}

/** claude-agent-service answers within 900 s or gives up (research R4). */
export const HOUSE_TIMEOUT_MS = 900_000;
export const PROVIDER_TIMEOUT_MS = 120_000;

/** One house call at a time in this process. */
export const houseGate = new Semaphore(1);

interface Answer {
	text: string;
	model: string;
}

export function createLlm(backend: Backend, deps: AdapterDeps): Llm {
	const timeoutMs =
		backend.kind === "house" ? HOUSE_TIMEOUT_MS : PROVIDER_TIMEOUT_MS;

	async function post(req: LlmRequest): Promise<Answer> {
		const http = buildRequest(backend, req);
		if (backend.kind === "openai_compatible") {
			const refused = await resolvedBaseUrlProblem(
				backend.baseUrl,
				deps.resolver,
			);
			if (refused) throw refused;
		}
		let response: Response;
		let bodyText: string;
		try {
			response = await deps.fetch(http.url, {
				method: "POST",
				headers: http.headers,
				body: JSON.stringify(http.body),
				// A redirect could lead past the base URL check; it is refused, not followed.
				redirect: "manual",
				signal: AbortSignal.timeout(timeoutMs),
			});
			bodyText = await response.text();
		} catch (err) {
			throw networkError(err);
		}
		if (response.status >= 300 && response.status < 400)
			throw new LlmError(
				"auth",
				response.status,
				"The provider answered with a redirect. Check the base URL.",
			);
		if (!response.ok) throw classifyHttpError(response.status, bodyText);
		let answer: unknown;
		try {
			answer = JSON.parse(bodyText);
		} catch {
			throw new LlmError(
				"bad_output",
				response.status,
				"The provider's answer is not JSON. Check the base URL.",
			);
		}
		const text = http.read(answer);
		if (text === null)
			throw new LlmError(
				"bad_output",
				response.status,
				"The provider's answer has no reply text. Check the base URL.",
			);
		return { text, model: http.model };
	}

	function send(req: LlmRequest): Promise<Answer> {
		return backend.kind === "house"
			? houseGate.run(() => post(req))
			: post(req);
	}

	async function record(
		req: LlmRequest,
		model: string,
		startedAt: number,
		outcome: { ok: true } | { ok: false; errorClass: LlmErrorClass | null },
	): Promise<void> {
		if (!deps.recordUsage) return;
		const at = deps.clock.now();
		await deps.recordUsage({
			purpose: req.purpose,
			backend: backend.kind,
			model,
			ok: outcome.ok,
			errorClass: outcome.ok ? null : outcome.errorClass,
			latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
			at,
		});
	}

	function modelFor(req: LlmRequest): string {
		return backend.kind === "house" ? HOUSE_MODELS[req.purpose] : backend.model;
	}

	/** One HTTP call with its usage record; a failure is recorded, then thrown. */
	async function call(req: LlmRequest): Promise<{
		answer: Answer;
		startedAt: number;
	}> {
		const startedAt = performance.now();
		try {
			return { answer: await send(req), startedAt };
		} catch (err) {
			await record(req, modelFor(req), startedAt, {
				ok: false,
				errorClass: err instanceof LlmError ? err.class : null,
			});
			throw err;
		}
	}

	return {
		backend: backend.kind,
		model: backend.kind === "house" ? HOUSE_MODELS.follow_up : backend.model,
		async complete(req) {
			const { answer, startedAt } = await call(req);
			await record(req, answer.model, startedAt, { ok: true });
			return answer.text;
		},
		async json<T>(req: LlmRequest & { schema: z.ZodType<T> }): Promise<T> {
			const system = withJsonInstruction(req.system);
			let user = req.user;
			let lastError = "";
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const asked: LlmRequest = {
					purpose: req.purpose,
					system,
					user,
					maxTokens: req.maxTokens,
				};
				const { answer, startedAt } = await call(asked);
				const reply = parseJsonReply(answer.text, req.schema);
				if (reply.ok) {
					await record(asked, answer.model, startedAt, { ok: true });
					return reply.value;
				}
				await record(asked, answer.model, startedAt, {
					ok: false,
					errorClass: "bad_output",
				});
				lastError = reply.error;
				user = `${req.user}${retryNote(reply.error)}`;
			}
			throw new LlmError(
				"bad_output",
				null,
				`The model's reply failed its schema twice: ${lastError}`,
			);
		},
	};
}
