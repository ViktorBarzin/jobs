/**
 * The SMTP MailSender against a fake transport, and the nodemailer options
 * it builds (research R2). Zero live calls.
 */
import { describe, expect, test } from "bun:test";

import { MailLoginError } from "../externals/types";
import {
	createSmtpSenderWith,
	envelopeOf,
	type SmtpEnvelope,
	type SmtpTransport,
	smtpTransportOptions,
} from "./smtp.server";

const RAW = new TextEncoder().encode(
	[
		"From: Alex Morgan <alex@candidate.example>",
		"To: Priya Shah <priya.shah@northbridge-talent.example>",
		"Cc: team@candidate.example",
		"Subject: Re: Senior Platform Engineer at Helix Payments",
		"Message-ID: <draft-1@jobs.example>",
		"In-Reply-To: <agency-band-gbp@fixtures.jobs.example>",
		"",
		"Hi Priya,",
		"",
	].join("\r\n"),
);

function transport(
	behaviour: { verify?: unknown; send?: unknown } = {},
): SmtpTransport & { sent: SmtpEnvelope[] } {
	const sent: SmtpEnvelope[] = [];
	return {
		sent,
		async verify() {
			if (behaviour.verify) throw behaviour.verify;
		},
		async sendRaw(envelope) {
			if (behaviour.send) throw behaviour.send;
			sent.push(envelope);
		},
	};
}

describe("the SMTP sender", () => {
	test("sends the message as built, to every To and Cc, from its From", async () => {
		const fake = transport();
		const result = await createSmtpSenderWith(fake).send({
			raw: RAW,
			messageId: "draft-1@jobs.example",
		});
		expect(result).toEqual({ ok: true, providerId: null });
		expect(fake.sent).toEqual([
			{
				from: "alex@candidate.example",
				to: ["priya.shah@northbridge-talent.example", "team@candidate.example"],
			},
		]);
	});

	test("edge case send fails: a refusal is a result with the server's words", async () => {
		const fake = transport({
			send: Object.assign(new Error("Message failed"), {
				code: "EMESSAGE",
				responseCode: 550,
				response: "550 5.7.1 Relaying denied",
			}),
		});
		expect(
			await createSmtpSenderWith(fake).send({ raw: RAW, messageId: "x@y" }),
		).toEqual({ ok: false, error: "550 5.7.1 Relaying denied" });
	});

	test("draft.reconcile: a timeout after DATA throws, so the Draft is not marked failed", async () => {
		for (const code of ["ETIMEDOUT", "ESOCKET", "ECONNECTION"]) {
			const lost = Object.assign(new Error("Timeout"), { code });
			await expect(
				createSmtpSenderWith(transport({ send: lost })).send({
					raw: RAW,
					messageId: "x@y",
				}),
			).rejects.toBe(lost);
		}
	});

	test("a 4xx reply is a refusal result", async () => {
		const fake = transport({
			send: Object.assign(new Error("Try later"), {
				code: "EMESSAGE",
				responseCode: 451,
				response: "451 4.3.0 Try again later",
			}),
		});
		expect(
			await createSmtpSenderWith(fake).send({ raw: RAW, messageId: "x@y" }),
		).toEqual({ ok: false, error: "451 4.3.0 Try again later" });
	});

	test("a refused login throws MailLoginError, at verify and at send", async () => {
		const auth = Object.assign(new Error("Invalid login"), {
			code: "EAUTH",
			response: "535 5.7.8 Error: authentication failed",
		});
		const sender = createSmtpSenderWith(
			transport({ verify: auth, send: auth }),
		);
		const atVerify = await sender.verify().catch((err: unknown) => err);
		expect(atVerify).toBeInstanceOf(MailLoginError);
		expect((atVerify as MailLoginError).protocol).toBe("smtp");
		expect((atVerify as MailLoginError).message).toContain("535");
		await expect(sender.send({ raw: RAW, messageId: "x@y" })).rejects.toThrow(
			MailLoginError,
		);
	});

	test("a message with no recipient is refused before any connection", async () => {
		const fake = transport();
		const raw = new TextEncoder().encode("From: a@b.example\r\n\r\nhi");
		expect(await envelopeOf(raw).catch((e: Error) => e.message)).toBe(
			"the message has no recipient",
		);
		expect(
			(await createSmtpSenderWith(fake).send({ raw, messageId: "x@y" })).ok,
		).toBe(false);
		expect(fake.sent).toEqual([]);
	});

	test("465 is implicit TLS, 587 must STARTTLS, and the certificate is checked against the typed name", () => {
		const login = {
			host: "203.0.113.10",
			servername: "smtp.example.com",
			username: "alex",
			password: "pw",
		};
		expect(smtpTransportOptions({ ...login, port: 465 })).toMatchObject({
			host: "203.0.113.10",
			secure: true,
			requireTLS: false,
			tls: { servername: "smtp.example.com" },
		});
		expect(smtpTransportOptions({ ...login, port: 587 })).toMatchObject({
			secure: false,
			requireTLS: true,
		});
	});
});
