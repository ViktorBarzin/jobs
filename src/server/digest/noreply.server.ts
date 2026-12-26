/**
 * The Digest's mailer (research R10): nodemailer to the homelab mail
 * server, logged in as noreply@viktorbarzin.me (the server lets an account
 * send only from its own address), STARTTLS required, the certificate
 * checked against SMTP_TLS_SERVERNAME when the host is the in-cluster
 * Service. One attempt per mail.
 */
import { createTransport, type SendMailOptions } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

import type { SmtpSettings } from "../env.server";
import type { NoreplyMail, NoreplyMailer } from "../externals/types";

/** `digest.sender`. */
export const NOREPLY_FROM = "Jobs <noreply@viktorbarzin.me>";

export function noreplyTransportOptions(
	settings: SmtpSettings,
): SMTPTransport.Options {
	return {
		host: settings.host,
		port: settings.port,
		secure: settings.port === 465,
		requireTLS: settings.port !== 465,
		...(settings.tlsServername
			? { tls: { servername: settings.tlsServername } }
			: {}),
		auth: { user: settings.user, pass: settings.password },
		connectionTimeout: 15_000,
		greetingTimeout: 15_000,
		socketTimeout: 30_000,
	};
}

/** The part of a nodemailer transport the mailer uses; tests pass their own. */
export interface NoreplyTransport {
	sendMail(
		mail: SendMailOptions,
	): Promise<{ rejected: ReadonlyArray<string | { address: string }> }>;
}

export function createNoreplyMailer(
	settings: SmtpSettings | null,
	transport: (options: SMTPTransport.Options) => NoreplyTransport = (options) =>
		createTransport(options),
): NoreplyMailer {
	let transporter: NoreplyTransport | null = null;
	return {
		async send(mail: NoreplyMail) {
			if (settings === null)
				throw new Error("SMTP_HOST is not set: the Digest cannot be sent");
			transporter ??= transport(noreplyTransportOptions(settings));
			const info = await transporter.sendMail({
				from: NOREPLY_FROM,
				to: mail.to,
				subject: mail.subject,
				text: mail.text,
				...(mail.html ? { html: mail.html } : {}),
			});
			if (info.rejected.length > 0)
				throw new Error(
					`the mail server refused ${info.rejected.map((r) => (typeof r === "string" ? r : r.address)).join(", ")}`,
				);
		},
	};
}
