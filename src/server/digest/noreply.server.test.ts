/**
 * The real noreply@ mailer's settings (research R10), with nodemailer's
 * transport replaced so no mail leaves the machine: logged in as noreply@,
 * STARTTLS required on 587, the certificate checked against the public name.
 */
import { expect, test } from "bun:test";
import type { SendMailOptions } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

import type { SmtpSettings } from "../env.server";
import { createNoreplyMailer, NOREPLY_FROM } from "./noreply.server";

const settings: SmtpSettings = {
	host: "mailserver.mailserver.svc.cluster.local",
	port: 587,
	tlsServername: "mail.viktorbarzin.me",
	user: "noreply@viktorbarzin.me",
	password: "fixture-password",
};

function recording(rejected: string[] = []) {
	const options: SMTPTransport.Options[] = [];
	const mails: SendMailOptions[] = [];
	const transport = (opts: SMTPTransport.Options) => {
		options.push(opts);
		return {
			async sendMail(mail: SendMailOptions) {
				mails.push(mail);
				return { rejected };
			},
		};
	};
	return { options, mails, transport };
}

test("digest.sender: the mailer logs in as noreply@ over STARTTLS and sends from it", async () => {
	const { options, mails, transport } = recording();
	const mailer = createNoreplyMailer(settings, transport);
	await mailer.send({
		to: "dana@example.com",
		subject: "Jobs: 1 Draft waiting",
		text: "hi",
	});
	await mailer.send({
		to: "eve@example.com",
		subject: "Jobs: 2 new Roles",
		text: "hi",
	});
	expect(options).toEqual([
		{
			host: "mailserver.mailserver.svc.cluster.local",
			port: 587,
			secure: false,
			requireTLS: true,
			tls: { servername: "mail.viktorbarzin.me" },
			auth: { user: "noreply@viktorbarzin.me", pass: "fixture-password" },
			connectionTimeout: 15_000,
			greetingTimeout: 15_000,
			socketTimeout: 30_000,
		},
	]);
	expect(NOREPLY_FROM).toBe("Jobs <noreply@viktorbarzin.me>");
	expect(mails).toEqual([
		{
			from: NOREPLY_FROM,
			to: "dana@example.com",
			subject: "Jobs: 1 Draft waiting",
			text: "hi",
		},
		{
			from: NOREPLY_FROM,
			to: "eve@example.com",
			subject: "Jobs: 2 new Roles",
			text: "hi",
		},
	]);
});

test("a refused recipient fails the send; no SMTP settings refuse every send", async () => {
	const { transport } = recording(["dana@example.com"]);
	await expect(
		createNoreplyMailer(settings, transport).send({
			to: "dana@example.com",
			subject: "s",
			text: "t",
		}),
	).rejects.toThrow("refused dana@example.com");
	await expect(
		createNoreplyMailer(null).send({
			to: "x@example.com",
			subject: "s",
			text: "t",
		}),
	).rejects.toThrow("SMTP_HOST is not set");
});
