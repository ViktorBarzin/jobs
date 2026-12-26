/**
 * The real HttpGet: one `fetch` per call, no retry, a 30 s timeout unless
 * the caller passes its own signal (budget rule). Redirects are followed by
 * fetch itself.
 */
import type { HttpGet, HttpRequestInit, HttpResponse } from "./types";

const TIMEOUT_MS = 30_000;
const USER_AGENT =
	"jobs.viktorbarzin.me (+https://jobs.viktorbarzin.me/privacy)";

function wrap(response: Response): HttpResponse {
	return {
		status: response.status,
		headers: response.headers,
		url: response.url,
		text: () => response.text(),
		json: () => response.json() as Promise<unknown>,
		bytes: async () => new Uint8Array(await response.arrayBuffer()),
	};
}

async function call(
	method: "GET" | "POST" | "PUT",
	url: string,
	body: string | undefined,
	init: HttpRequestInit = {},
): Promise<HttpResponse> {
	const response = await fetch(url, {
		method,
		headers: { "user-agent": USER_AGENT, ...init.headers },
		signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
		...(body === undefined ? {} : { body }),
	});
	return wrap(response);
}

export function createHttp(): HttpGet {
	return {
		get: (url, init) => call("GET", url, undefined, init),
		post: (url, body, init) => call("POST", url, body, init),
		put: (url, body, init) => call("PUT", url, body, init),
	};
}
