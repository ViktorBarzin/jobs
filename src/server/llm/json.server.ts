/**
 * Portable structured output (research R5): the prompt asks for one JSON
 * object, code strips any fences, parses, and checks the zod schema. No
 * back end's native JSON mode is used, so all of them behave the same.
 */
import type { z } from "zod";

export const JSON_INSTRUCTION = "Respond with one JSON object only.";

export function withJsonInstruction(system: string): string {
	return system.includes(JSON_INSTRUCTION)
		? system
		: `${system.trimEnd()}\n\n${JSON_INSTRUCTION}`;
}

/** The text inside a ```json fence, or the text itself. */
export function stripFences(text: string): string {
	const trimmed = text.trim();
	const fenced = /^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)\n?\s*```$/.exec(trimmed);
	return (fenced?.[1] ?? trimmed).trim();
}

export type JsonReply<T> =
	| { ok: true; value: T }
	| { ok: false; error: string };

function parseLoose(text: string): unknown {
	const body = stripFences(text);
	try {
		return JSON.parse(body);
	} catch (err) {
		// Prose around the object: take the outermost braces.
		const start = body.indexOf("{");
		const end = body.lastIndexOf("}");
		if (start !== -1 && end > start)
			return JSON.parse(body.slice(start, end + 1));
		throw err;
	}
}

function zodMessage(error: z.ZodError): string {
	return error.issues
		.slice(0, 10)
		.map((issue) => {
			const path = issue.path.map(String).join(".");
			return path ? `${path}: ${issue.message}` : issue.message;
		})
		.join("; ");
}

export function parseJsonReply<T>(
	text: string,
	schema: z.ZodType<T>,
): JsonReply<T> {
	let value: unknown;
	try {
		value = parseLoose(text);
	} catch {
		return { ok: false, error: "the reply is not valid JSON" };
	}
	const parsed = schema.safeParse(value);
	return parsed.success
		? { ok: true, value: parsed.data }
		: { ok: false, error: zodMessage(parsed.error) };
}

/** Appended to the user message for the one retry: the validation error, quoted. */
export function retryNote(error: string): string {
	return `\n\nYour previous reply could not be used: ${error}. ${JSON_INSTRUCTION}`;
}
