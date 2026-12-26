/**
 * Test only: a `fetch` that answers from the saved provider answers in
 * `__fixtures__/providers/` and records every request, so the adapter is
 * tested against real response shapes with zero live calls.
 */
import answers from "./__fixtures__/providers/answers.json";
import errors from "./__fixtures__/providers/errors.json";
import type { Fetch } from "./adapter.server";

export type FixtureBackend = "openai_compatible" | "anthropic" | "house";

export interface ErrorCase {
	name: string;
	backend: FixtureBackend;
	status: number;
	body: unknown;
	class: string;
	message: string;
}

const BACKEND_NAMES: readonly FixtureBackend[] = [
	"openai_compatible",
	"anthropic",
	"house",
];

export const ERROR_CASES: ErrorCase[] = errors.cases.map((c) => {
	const backend = BACKEND_NAMES.find((b) => b === c.backend);
	if (!backend) throw new Error(`${c.name}: unknown backend ${c.backend}`);
	return { ...c, backend };
});

export interface SentRequest {
	url: string;
	headers: Record<string, string>;
	body: Record<string, unknown>;
}

export interface Reply {
	status: number;
	body: unknown;
}

/** The saved 2xx answer of a back end, with its reply text swapped when given. */
export function okAnswer(backend: FixtureBackend, text?: string): Reply {
	if (text === undefined)
		return { status: 200, body: structuredClone(answers[backend]) };
	if (backend === "anthropic")
		return {
			status: 200,
			body: { ...answers.anthropic, content: [{ type: "text", text }] },
		};
	const saved = answers[backend];
	return {
		status: 200,
		body: {
			...saved,
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: text },
					finish_reason: "stop",
				},
			],
		},
	};
}

export interface FixtureFetch {
	fetch: Fetch;
	sent: SentRequest[];
}

/** Answers each request with the next reply; the last one repeats. */
export function fixtureFetch(...replies: (Reply | Error)[]): FixtureFetch {
	const sent: SentRequest[] = [];
	let n = 0;
	const fetch: Fetch = async (url, init) => {
		sent.push({
			url,
			headers: { ...(init.headers as Record<string, string>) },
			body: JSON.parse(String(init.body)) as Record<string, unknown>,
		});
		const reply = replies[Math.min(n, replies.length - 1)];
		n += 1;
		if (!reply) throw new Error("fixtureFetch has no replies");
		if (reply instanceof Error) throw reply;
		return new Response(
			typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
			{ status: reply.status, headers: { "content-type": "application/json" } },
		);
	};
	return { fetch, sent };
}
