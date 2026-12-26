/**
 * The one error every LLM back end throws (contracts/llm.md). `auth`,
 * `payment` and `rate_limit` stop the User's run and are written to
 * `llm_keys.last_error*` (`llm.stop-on-auth-error`); `transient` leaves the
 * item for the next run; `bad_output` is a reply that failed its schema
 * twice.
 */
import type { LlmErrorClass } from "./types";

export class LlmError extends Error {
	readonly class: LlmErrorClass;
	/** The provider's HTTP status; null when no response came back. */
	readonly status: number | null;

	constructor(
		errorClass: LlmErrorClass,
		status: number | null,
		message: string,
	) {
		super(message);
		this.name = "LlmError";
		this.class = errorClass;
		this.status = status;
	}

	/** True for the classes that stop the User's whole run. */
	get stopsRun(): boolean {
		return (
			this.class === "auth" ||
			this.class === "payment" ||
			this.class === "rate_limit"
		);
	}
}

export function isLlmError(err: unknown): err is LlmError {
	return err instanceof LlmError;
}
