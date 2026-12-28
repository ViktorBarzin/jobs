/**
 * The HTTP request each back end gets, and where its answer keeps the text
 * (research R4, R5). No request carries `tools`, `functions`, `tool_choice`,
 * `response_format` or file parts (`triage.no-tools`); the house request
 * adds `no_tools: true`, which runs claude-agent-service's CLI with no tools,
 * no MCP and an empty scratch directory.
 */
import type { Backend, LlmRequest, Purpose } from "../externals/types";

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";

/** The house model per purpose: haiku for sorting, sonnet for writing (research R4). */
export const HOUSE_MODELS: Record<Purpose, "haiku" | "sonnet"> = {
	classify: "haiku",
	extract: "haiku",
	key_check: "haiku",
	follow_up: "sonnet",
	probe: "sonnet",
	research: "sonnet",
	interview: "sonnet",
};

/** Temperature 0 for classify and extract, 0.4 for writing and the Setup Interview (contracts/llm.md). */
export function temperatureFor(purpose: Purpose): number {
	return purpose === "follow_up" ||
		purpose === "probe" ||
		purpose === "research" ||
		purpose === "interview"
		? 0.4
		: 0;
}

export interface ProviderRequest {
	url: string;
	headers: Record<string, string>;
	body: Record<string, unknown>;
	/** The model this call runs on, for the `llm_usage` row. */
	model: string;
	/** The reply text from the parsed answer; null when the shape is not the provider's. */
	read(answer: unknown): string | null;
}

function field(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[key]
		: undefined;
}

/** `choices[0].message.content`; an empty string is an answer (a key check cut short). */
function readChatCompletion(answer: unknown): string | null {
	const choices = field(answer, "choices");
	if (!Array.isArray(choices) || choices.length === 0) return null;
	const content = field(field(choices[0], "message"), "content");
	if (typeof content === "string") return content;
	return content === null ? "" : null;
}

/** The `text` blocks of `content`, joined. */
function readAnthropicMessage(answer: unknown): string | null {
	const content = field(answer, "content");
	if (!Array.isArray(content)) return null;
	return content
		.filter((block) => field(block, "type") === "text")
		.map((block) => {
			const t = field(block, "text");
			return typeof t === "string" ? t : "";
		})
		.join("");
}

function chatMessages(req: LlmRequest) {
	return [
		{ role: "system", content: req.system },
		{ role: "user", content: req.user },
	];
}

export function chatCompletionsUrl(baseUrl: string): string {
	return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

export function buildRequest(
	backend: Backend,
	req: LlmRequest,
): ProviderRequest {
	const temperature = temperatureFor(req.purpose);
	switch (backend.kind) {
		case "house": {
			const model = HOUSE_MODELS[req.purpose];
			return {
				url: `${backend.url.replace(/\/+$/, "")}/v1/chat/completions`,
				headers: {
					authorization: `Bearer ${backend.token}`,
					"content-type": "application/json",
				},
				body: {
					model,
					messages: chatMessages(req),
					max_tokens: req.maxTokens,
					temperature,
					no_tools: true,
				},
				model,
				read: readChatCompletion,
			};
		}
		case "openai_compatible":
			return {
				url: chatCompletionsUrl(backend.baseUrl),
				headers: {
					authorization: `Bearer ${backend.apiKey}`,
					"content-type": "application/json",
				},
				body: {
					model: backend.model,
					messages: chatMessages(req),
					max_tokens: req.maxTokens,
					temperature,
				},
				model: backend.model,
				read: readChatCompletion,
			};
		case "anthropic":
			return {
				url: ANTHROPIC_URL,
				headers: {
					"x-api-key": backend.apiKey,
					"anthropic-version": ANTHROPIC_VERSION,
					"content-type": "application/json",
				},
				body: {
					model: backend.model,
					system: req.system,
					messages: [{ role: "user", content: req.user }],
					max_tokens: req.maxTokens,
					temperature,
				},
				model: backend.model,
				read: readAnthropicMessage,
			};
	}
}
