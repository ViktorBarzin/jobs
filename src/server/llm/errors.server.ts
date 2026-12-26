/**
 * Provider answers to LlmError classes (research R5). One table for all
 * three back ends, decided from the HTTP status and the body:
 *
 * | Class        | When                                                                  |
 * |--------------|-----------------------------------------------------------------------|
 * | `auth`       | 401, 403; 400 naming a wrong model or key; any other 4xx (a wrong      |
 * |              | model or base URL is refused alike)                                   |
 * | `payment`    | 402; 429 with a quota, credit or spend-limit code; Anthropic 400 that  |
 * |              | names usage limits or a low credit balance                            |
 * | `rate_limit` | any other 429                                                         |
 * | `bad_output` | any other 400, 413, 422: this request was refused (too long, bad      |
 * |              | content), not the key, so only this item fails                        |
 * | `transient`  | 5xx, 529, 408, 409, 425, a timeout, a network error                   |
 *
 * The adapter also gives `bad_output` for a reply that fails its schema.
 * The message is the provider's own words, so the User sees why their key
 * was refused.
 */
import { LlmError } from "../externals/llm-error";
import type { LlmErrorClass } from "../externals/types";

const MAX_MESSAGE = 500;

/** Codes that mean money, not speed: retrying will not help (research R5). */
const PAYMENT_CODE =
	/^(insufficient_quota|credit_balance_exhausted|billing_error|enforced_spend_limit_reached|[a-z_]*_spend_limit_exceeded)$/;
/** The same, said in the message only (Anthropic's 400s, OpenAI's 429 text). */
/** A 400 with one of these codes is about the key's set-up, which every call shares. */
const SETUP_CODE =
	/^(invalid_api_key|model_not_found|model_decommissioned|model_not_available|invalid_model)$/;
const PAYMENT_TEXT =
	/usage limits|credit balance is too low|insufficient_quota|insufficient credits|exceeded your current quota/i;

interface ParsedBody {
	message: string | null;
	codes: string[];
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * The shapes seen in the wild: OpenAI, Groq and OpenRouter put
 * `{ error: { message, type, code } }`; Anthropic `{ type: "error", error:
 * { type, message } }`; claude-agent-service `{ error, detail }` or
 * FastAPI's `{ detail }`.
 */
function parseBody(bodyText: string): ParsedBody {
	let json: unknown;
	try {
		json = JSON.parse(bodyText);
	} catch {
		return { message: text(bodyText.replace(/<[^>]*>/g, " ")), codes: [] };
	}
	const top = record(json);
	if (!top) return { message: text(bodyText), codes: [] };
	const nested = record(top.error);
	const codes = [nested?.code, nested?.type, top.code]
		.map((c) => (typeof c === "string" ? c : null))
		.filter((c): c is string => c !== null);
	const detail = text(top.detail);
	const message =
		text(nested?.message) ??
		(text(top.error) && detail
			? `${text(top.error)}: ${detail}`
			: (text(top.error) ?? text(top.message) ?? detail));
	return { message, codes };
}

function shorten(message: string): string {
	const oneLine = message.replace(/\s+/g, " ").trim();
	return oneLine.length > MAX_MESSAGE
		? `${oneLine.slice(0, MAX_MESSAGE - 3)}...`
		: oneLine;
}

function classOf(status: number, body: ParsedBody): LlmErrorClass {
	const paymentCode = body.codes.some((c) => PAYMENT_CODE.test(c));
	const paymentText = body.message !== null && PAYMENT_TEXT.test(body.message);
	if (status === 401 || status === 403) return "auth";
	if (status === 402) return "payment";
	if (status === 429)
		return paymentCode || paymentText ? "payment" : "rate_limit";
	if (status === 400 && (paymentCode || paymentText)) return "payment";
	if (status === 408 || status === 409 || status === 425) return "transient";
	if (status === 400 && body.codes.some((c) => SETUP_CODE.test(c)))
		return "auth";
	if (status === 400 || status === 413 || status === 422) return "bad_output";
	if (status >= 400 && status < 500) return "auth";
	return "transient";
}

/** The LlmError for a non-2xx answer. */
export function classifyHttpError(status: number, bodyText: string): LlmError {
	const body = parseBody(bodyText);
	return new LlmError(
		classOf(status, body),
		status,
		shorten(body.message ?? `HTTP ${status}`),
	);
}

/** No answer at all: a timeout, a refused connection, a DNS failure. */
export function networkError(err: unknown): LlmError {
	if (err instanceof LlmError) return err;
	const name = err instanceof Error ? err.name : "";
	if (name === "TimeoutError" || name === "AbortError")
		return new LlmError(
			"transient",
			null,
			"The provider did not answer in time.",
		);
	const detail = err instanceof Error ? err.message : String(err);
	return new LlmError(
		"transient",
		null,
		shorten(`Could not reach the provider: ${detail}`),
	);
}
