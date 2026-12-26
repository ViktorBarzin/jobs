/**
 * A Connected Mailbox's reader and sender, built from its row: the secret
 * decrypted (AAD `mailboxes:secret:<id>:<sub>`), and for IMAP and SMTP each
 * host passed through the host guard again on every connection, so a DNS
 * answer that changed since connect cannot reach a private address.
 */
import { decryptSecret, encryptSecret } from "../crypto.server";
import type { Mailbox } from "../db/schema.server";
import { mailboxHostAliases } from "../env.server";
import type { Externals } from "../externals/index.server";
import type { MailReader, MailSender } from "../externals/types";
import { createGmailReader, createGmailSender } from "./gmail.server";
import {
	dnsResolver,
	fixtureResolver,
	type GuardedHost,
	guardHost,
	type HostResolver,
} from "./hosts.server";

/** The mailbox has no secret (disconnected) or no server settings. */
export class MailboxUnusable extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MailboxUnusable";
	}
}

/** The resolver for the host guard: DNS, or a fixed public address with the fakes. */
export function resolverFor(externals: Pick<Externals, "fake">): HostResolver {
	return externals.fake ? fixtureResolver : dnsResolver;
}

export function guard(
	externals: Pick<Externals, "fake">,
	host: string,
): Promise<GuardedHost> {
	return guardHost(host, {
		aliases: mailboxHostAliases(),
		resolver: resolverFor(externals),
	});
}

function secretRef(mailbox: Pick<Mailbox, "id" | "userSub">) {
	return {
		table: "mailboxes" as const,
		column: "secret" as const,
		rowId: mailbox.id,
		userSub: mailbox.userSub,
	};
}

export function sealMailboxSecret(
	mailbox: Pick<Mailbox, "id" | "userSub">,
	plaintext: string,
): Promise<Uint8Array> {
	return encryptSecret(secretRef(mailbox), plaintext);
}

export async function openMailboxSecret(
	mailbox: Pick<Mailbox, "id" | "userSub" | "secret">,
): Promise<string> {
	if (!mailbox.secret)
		throw new MailboxUnusable("The mailbox is disconnected.");
	return decryptSecret(secretRef(mailbox), mailbox.secret);
}

function imapSettings(mailbox: Mailbox) {
	const { imapHost, imapPort, smtpHost, smtpPort, username } = mailbox;
	if (!imapHost || !imapPort || !smtpHost || !smtpPort || !username)
		throw new MailboxUnusable("The mailbox has no IMAP and SMTP settings.");
	return { imapHost, imapPort, smtpHost, smtpPort, username };
}

/** The mailbox's MailReader. Throws HostRefused, MailboxUnusable or SecretError. */
export async function readerFor(
	externals: Externals,
	mailbox: Mailbox,
): Promise<MailReader> {
	const secret = await openMailboxSecret(mailbox);
	if (mailbox.kind === "gmail")
		return createGmailReader(externals.google, secret, () =>
			externals.clock.now(),
		);
	const settings = imapSettings(mailbox);
	const target = await guard(externals, settings.imapHost);
	return externals.imap({
		...target,
		port: settings.imapPort,
		username: settings.username,
		password: secret,
		sentFolder: mailbox.sentFolder,
	});
}

/** The mailbox's MailSender. Throws HostRefused, MailboxUnusable or SecretError. */
export async function senderFor(
	externals: Externals,
	mailbox: Mailbox,
): Promise<MailSender> {
	const secret = await openMailboxSecret(mailbox);
	if (mailbox.kind === "gmail")
		return createGmailSender(externals.google, secret);
	const settings = imapSettings(mailbox);
	const target = await guard(externals, settings.smtpHost);
	return externals.smtp({
		...target,
		port: settings.smtpPort,
		username: settings.username,
		password: secret,
	});
}
