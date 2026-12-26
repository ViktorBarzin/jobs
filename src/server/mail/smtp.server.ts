/**
 * The SMTP MailSender (research R2) on nodemailer: implicit TLS on 465,
 * STARTTLS required on any other port, the certificate checked against the
 * entered host name. One attempt per call. A message the server refuses
 * with a 4xx or 5xx reply is a result (`{ ok: false }`), so the Draft goes
 * back with the error shown. A refused login throws MailLoginError. Any other
 * failure (a timeout, a dropped socket) throws as it is: the server may have
 * taken the mail already, so the Draft stays `sending` for reconcile.
 *
 * The message is sent as built (`raw`), with an envelope read from its own
 * From, To and Cc headers. The sender runs over `SmtpTransport`, a seam the
 * nodemailer adapter fills, so it is tested against a fake transport.
 */
import { type AddressObject, simpleParser } from "mailparser";
import { createTransport } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

import {
	type MailLogin,
	MailLoginError,
	type MailSender,
	type OutgoingMail,
	type SendResult,
} from "../externals/types";

export interface SmtpEnvelope {
	from: string;
	to: string[];
}

export interface SmtpTransport {
	verify(): Promise<void>;
	sendRaw(envelope: SmtpEnvelope, raw: Uint8Array): Promise<void>;
}

/** A nodemailer error's code and the server's reply, when there was one. */
interface SmtpErrorLike {
	code?: string;
	responseCode?: number;
	response?: string;
	message?: string;
}

function asSmtpError(err: unknown): SmtpErrorLike {
	return typeof err === "object" && err !== null ? (err as SmtpErrorLike) : {};
}

function describe(err: unknown): string {
	const e = asSmtpError(err);
	return (
		e.response ||
		e.message ||
		(err instanceof Error ? err.name : String(err))
	).trim();
}

export function smtpTransportOptions(login: MailLogin): SMTPTransport.Options {
	const implicitTls = login.port === 465;
	return {
		host: login.host,
		port: login.port,
		secure: implicitTls,
		requireTLS: !implicitTls,
		tls: { servername: login.servername },
		auth: { user: login.username, pass: login.password },
		connectionTimeout: 20_000,
		greetingTimeout: 20_000,
		socketTimeout: 60_000,
	};
}

/** The nodemailer adapter. */
export function nodemailerTransport(login: MailLogin): SmtpTransport {
	const transport = createTransport(smtpTransportOptions(login));
	return {
		async verify() {
			await transport.verify();
		},
		async sendRaw(envelope, raw) {
			await transport.sendMail({
				envelope: { from: envelope.from, to: envelope.to },
				raw: Buffer.from(raw),
			});
		},
	};
}

function addressesOf(
	value: AddressObject | AddressObject[] | undefined,
): string[] {
	const objects =
		value === undefined ? [] : Array.isArray(value) ? value : [value];
	return objects.flatMap((o) =>
		o.value.flatMap((entry) =>
			(entry.group ?? [entry]).flatMap((m) => (m.address ? [m.address] : [])),
		),
	);
}

/** The SMTP envelope of a built message: its From, and every To, Cc and Bcc. */
export async function envelopeOf(raw: Uint8Array): Promise<SmtpEnvelope> {
	const parsed = await simpleParser(Buffer.from(raw));
	const from = addressesOf(parsed.from)[0];
	const to = [
		...addressesOf(parsed.to),
		...addressesOf(parsed.cc),
		...addressesOf(parsed.bcc),
	];
	if (!from) throw new Error("the message has no From address");
	if (to.length === 0) throw new Error("the message has no recipient");
	return { from, to: [...new Set(to)] };
}

export function createSmtpSenderWith(transport: SmtpTransport): MailSender {
	return {
		async verify() {
			try {
				await transport.verify();
			} catch (err) {
				throw new MailLoginError("smtp", describe(err));
			}
		},
		async send(mail: OutgoingMail): Promise<SendResult> {
			let envelope: SmtpEnvelope;
			try {
				envelope = await envelopeOf(mail.raw);
			} catch (err) {
				return { ok: false, error: describe(err) };
			}
			try {
				await transport.sendRaw(envelope, mail.raw);
				return { ok: true, providerId: null };
			} catch (err) {
				const e = asSmtpError(err);
				if (e.code === "EAUTH") throw new MailLoginError("smtp", describe(err));
				// Only a 4xx or 5xx reply proves the mail did not leave.
				if (
					typeof e.responseCode === "number" &&
					e.responseCode >= 400 &&
					e.responseCode < 600
				)
					return { ok: false, error: describe(err) };
				throw err;
			}
		},
	};
}

/** The real SMTP MailSender that externals() hands out outside fake mode. */
export function createSmtpSender(login: MailLogin): MailSender {
	return createSmtpSenderWith(nodemailerTransport(login));
}
