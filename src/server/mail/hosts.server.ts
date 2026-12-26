/**
 * The mailbox host guard (research R2): a host a User types is resolved
 * once, and a private, loopback, link-local, cluster or otherwise
 * non-public address is refused before any connection. The connection then
 * goes to the resolved IP with the typed name as TLS servername, so a DNS
 * answer that changes between the check and the connect cannot point the
 * worker at a cluster service.
 *
 * MAILBOX_HOST_ALIASES maps a public name to the in-cluster host it is
 * reached at (mail.viktorbarzin.me to the mailserver Service); an aliased
 * host is trusted and keeps its public name as servername.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** The host the User typed was refused; nothing was connected to. */
export class HostRefused extends Error {
	readonly host: string;
	constructor(host: string, message: string) {
		super(message);
		this.name = "HostRefused";
		this.host = host;
	}
}

/** Where to connect after the guard. */
export interface GuardedHost {
	/** The IP (or in-cluster alias) to connect to. */
	host: string;
	/** The name the TLS certificate must carry. */
	servername: string;
}

export interface HostResolver {
	/** Every address the name resolves to. Throws when it resolves to none. */
	addresses(name: string): Promise<string[]>;
}

/** The system resolver: one lookup per guarded connection. */
export const dnsResolver: HostResolver = {
	async addresses(name) {
		const results = await lookup(name, { all: true, verbatim: true });
		return results.map((r) => r.address);
	},
};

/**
 * The resolver with FAKE_EXTERNALS=fixtures: every public-looking name is
 * one documentation address (TEST-NET-3), so tests make no DNS query.
 */
export const fixtureResolver: HostResolver = {
	async addresses() {
		return ["203.0.113.10"];
	},
};

const HOST_PATTERN =
	/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Names that only mean something inside a network: never a User's mail server. */
const INTERNAL_SUFFIXES = [
	".localhost",
	".local",
	".internal",
	".lan",
	".home.arpa",
	".svc",
	".cluster.local",
];

type Range4 = readonly [number, number];

/** IPv4 ranges that are not public unicast (RFC 6890 and friends). */
const PRIVATE_V4: readonly Range4[] = [
	cidr4("0.0.0.0", 8),
	cidr4("10.0.0.0", 8),
	cidr4("100.64.0.0", 10),
	cidr4("127.0.0.0", 8),
	cidr4("169.254.0.0", 16),
	cidr4("172.16.0.0", 12),
	cidr4("192.0.0.0", 24),
	cidr4("192.168.0.0", 16),
	cidr4("198.18.0.0", 15),
	cidr4("224.0.0.0", 4),
	cidr4("240.0.0.0", 4),
];

function v4ToInt(ip: string): number {
	return ip
		.split(".")
		.reduce((acc, part) => (acc * 256 + Number(part)) >>> 0, 0);
}

function cidr4(base: string, bits: number): Range4 {
	const size = 2 ** (32 - bits);
	const start = v4ToInt(base);
	return [start, start + size - 1];
}

function privateV4(ip: string): boolean {
	const n = v4ToInt(ip);
	return PRIVATE_V4.some(([lo, hi]) => n >= lo && n <= hi);
}

/** The 8 groups of an IPv6 address, as numbers; an embedded IPv4 tail is folded in. */
function v6Groups(ip: string): number[] {
	let text = ip.toLowerCase().split("%")[0] ?? "";
	const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
	if (tail?.[1]) {
		const n = v4ToInt(tail[1]);
		text = `${text.slice(0, -tail[1].length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
	}
	const [head = "", rest] = text.split("::");
	const left = head ? head.split(":") : [];
	const right = rest ? rest.split(":") : [];
	const fill =
		rest === undefined ? [] : Array(8 - left.length - right.length).fill("0");
	return [...left, ...fill, ...right].map((g) => Number.parseInt(g || "0", 16));
}

function privateV6(ip: string): boolean {
	const g = v6Groups(ip);
	const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, h7 = 0, h8 = 0] = g;
	const v4 = `${h7 >> 8}.${h7 & 0xff}.${h8 >> 8}.${h8 & 0xff}`;
	if (g.every((x) => x === 0)) return true; // ::
	if (g.slice(0, 7).every((x) => x === 0) && h8 === 1) return true; // ::1
	// ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible): judge the IPv4.
	if (
		a === 0 &&
		b === 0 &&
		c === 0 &&
		d === 0 &&
		e === 0 &&
		(f === 0xffff || f === 0)
	)
		return privateV4(v4);
	// 64:ff9b::/96 (NAT64): judge the IPv4 it carries.
	if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0)
		return privateV4(v4);
	if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
	if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
	if ((a & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
	if ((a & 0xff00) === 0xff00) return true; // multicast
	if (a === 0x2001 && b === 0x0db8) return true; // documentation
	return false;
}

/** True when the address is not public unicast. */
export function isPrivateAddress(ip: string): boolean {
	const family = isIP(ip);
	if (family === 4) return privateV4(ip);
	if (family === 6) return privateV6(ip);
	return true;
}

function refuse(host: string, why: string): never {
	throw new HostRefused(
		host,
		`${host} is ${why}. Enter your provider's public mail server name.`,
	);
}

/** The typed host, trimmed, lower case, without a trailing dot or IPv6 brackets. */
export function normaliseHost(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "");
}

/**
 * Where to connect for a host the User typed, or HostRefused. An IP literal
 * is judged as it is; a name is checked, resolved once, and every address
 * it resolves to must be public.
 */
export async function guardHost(
	raw: string,
	options: { aliases: ReadonlyMap<string, string>; resolver: HostResolver },
): Promise<GuardedHost> {
	const host = normaliseHost(raw);
	if (!host) refuse(raw, "empty");
	const alias = options.aliases.get(host);
	if (alias) return { host: alias, servername: host };
	if (isIP(host)) {
		if (isPrivateAddress(host)) refuse(host, "a private or local address");
		return { host, servername: host };
	}
	if (!HOST_PATTERN.test(host)) refuse(host, "not a valid host name");
	if (host === "localhost" || INTERNAL_SUFFIXES.some((s) => host.endsWith(s)))
		refuse(host, "a local name");
	if (!host.includes(".")) refuse(host, "a local name");
	let addresses: string[];
	try {
		addresses = await options.resolver.addresses(host);
	} catch {
		refuse(host, "a name that does not resolve");
	}
	if (addresses.length === 0) refuse(host, "a name that does not resolve");
	if (addresses.some(isPrivateAddress))
		refuse(host, "a name that resolves to a private or local address");
	const [first] = addresses;
	if (first === undefined) refuse(host, "a name that does not resolve");
	return { host: first, servername: host };
}
