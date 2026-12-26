/**
 * The host guard (research R2): private and local hosts are refused before
 * any connection; a public name connects to the address it resolved to,
 * with the typed name as TLS servername.
 */
import { describe, expect, test } from "bun:test";

import {
	guardHost,
	HostRefused,
	type HostResolver,
	isPrivateAddress,
} from "./hosts.server";

function resolver(answers: Record<string, string[]>): HostResolver & {
	asked: string[];
} {
	const asked: string[] = [];
	return {
		asked,
		async addresses(name) {
			asked.push(name);
			const answer = answers[name];
			if (!answer) throw new Error(`ENOTFOUND ${name}`);
			return answer;
		},
	};
}

const none = new Map<string, string>();

describe("the mailbox host guard", () => {
	test("mailbox.imap-smtp: 10.0.0.5 and localhost are refused without a lookup", async () => {
		const dns = resolver({});
		for (const host of ["10.0.0.5", "localhost", "LOCALHOST.", "[::1]"])
			await expect(
				guardHost(host, { aliases: none, resolver: dns }),
			).rejects.toBeInstanceOf(HostRefused);
		expect(dns.asked).toEqual([]);
	});

	test("every private, loopback, link-local, carrier-grade and special range is refused", () => {
		for (const ip of [
			"0.0.0.0",
			"10.1.2.3",
			"100.64.0.1",
			"127.0.0.1",
			"169.254.169.254",
			"172.16.0.1",
			"172.31.255.255",
			"192.168.1.1",
			"192.0.0.8",
			"198.18.0.1",
			"224.0.0.1",
			"255.255.255.255",
			"::",
			"::1",
			"fd00::1",
			"fe80::1",
			"ff02::1",
			"::ffff:10.0.0.5",
			"::ffff:127.0.0.1",
			"64:ff9b::a00:5",
		])
			expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
		for (const ip of [
			"1.1.1.1",
			"172.32.0.1",
			"203.0.113.10",
			"2a00:1450:4009:81f::200e",
			"::ffff:8.8.8.8",
		])
			expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
	});

	test("cluster and local names are refused without a lookup", async () => {
		const dns = resolver({});
		for (const host of [
			"mailserver",
			"mailserver.mailserver.svc.cluster.local",
			"mail.svc",
			"printer.local",
			"box.internal",
			"bad_host!.example",
		])
			await expect(
				guardHost(host, { aliases: none, resolver: dns }),
			).rejects.toBeInstanceOf(HostRefused);
		expect(dns.asked).toEqual([]);
	});

	test("a public name that resolves to a private address is refused", async () => {
		const dns = resolver({
			"rebind.example.com": ["93.184.216.34", "10.0.0.5"],
		});
		await expect(
			guardHost("rebind.example.com", { aliases: none, resolver: dns }),
		).rejects.toThrow("resolves to a private or local address");
	});

	test("a name that does not resolve is refused", async () => {
		await expect(
			guardHost("nowhere.example.com", {
				aliases: none,
				resolver: resolver({}),
			}),
		).rejects.toThrow("does not resolve");
	});

	test("a public name connects to its resolved address, checked against the typed name", async () => {
		const dns = resolver({ "imap.fastmail.com": ["103.168.172.45"] });
		expect(
			await guardHost(" IMAP.Fastmail.com ", { aliases: none, resolver: dns }),
		).toEqual({ host: "103.168.172.45", servername: "imap.fastmail.com" });
	});

	test("MAILBOX_HOST_ALIASES reaches the homelab mail server inside the cluster, keeping its public name", async () => {
		const dns = resolver({});
		const aliases = new Map([
			["mail.viktorbarzin.me", "mailserver.mailserver.svc.cluster.local"],
		]);
		expect(
			await guardHost("mail.viktorbarzin.me", { aliases, resolver: dns }),
		).toEqual({
			host: "mailserver.mailserver.svc.cluster.local",
			servername: "mail.viktorbarzin.me",
		});
		expect(dns.asked).toEqual([]);
	});
});
