/**
 * The base URL of an OpenAI-compatible LLM Key (data-model.md: `https:`
 * only). The server calls it and shows the User what it answered, so a
 * URL that names this host, a private network or a cluster Service is
 * refused before any request: the key check must not become a way to read
 * inside the homelab.
 */
import { LlmError } from "../externals/llm-error";
import {
	type HostResolver,
	isPrivateAddress,
	normaliseHost,
} from "../mail/hosts.server";

const INTERNAL_SUFFIXES = [
	".local",
	".localhost",
	".internal",
	".lan",
	".home",
	".svc",
	".cluster.local",
];

function privateIpv4(host: string): boolean {
	const parts = host.split(".").map(Number);
	if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p)))
		return false;
	const [a = 0, b = 0] = parts;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		a >= 224
	);
}

/** The reason a base URL is refused, or null when it may be called. */
export function baseUrlProblem(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "The base URL is not a URL.";
	}
	if (url.protocol !== "https:")
		return "The base URL must start with https://.";
	if (url.username || url.password)
		return "Put the key in the key field, not in the base URL.";
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (host.startsWith("[") || host.includes(":"))
		return "Use the provider's host name, not an IP address.";
	if (/^\d+(\.\d+){3}$/.test(host))
		return privateIpv4(host)
			? "The base URL points at a private network."
			: "Use the provider's host name, not an IP address.";
	if (
		!host.includes(".") ||
		host === "localhost" ||
		INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))
	)
		return "The base URL points at a private network.";
	return null;
}

/** Trailing slashes off, so `.../v1/` and `.../v1` are one key. */
export function normaliseBaseUrl(raw: string): string {
	return raw.trim().replace(/\/+$/, "");
}

/**
 * The resolved side of the check, run before every call to a User's base
 * URL: the name in `baseUrlProblem` can still resolve to a private address,
 * so every address it resolves to must be public (the mailbox host guard's
 * rule, research R2). An LlmError when the call must not go out.
 */
export async function resolvedBaseUrlProblem(
	raw: string,
	resolver: HostResolver,
): Promise<LlmError | null> {
	const host = normaliseHost(new URL(raw).hostname);
	let addresses: string[];
	try {
		addresses = await resolver.addresses(host);
	} catch {
		return new LlmError(
			"transient",
			null,
			"Could not resolve the base URL's host name.",
		);
	}
	if (addresses.length === 0)
		return new LlmError(
			"transient",
			null,
			"Could not resolve the base URL's host name.",
		);
	if (addresses.some(isPrivateAddress))
		return new LlmError(
			"auth",
			null,
			"The base URL points at a private network.",
		);
	return null;
}
