/**
 * The fixture SMTP server (test only): a MailSender that records every raw
 * MIME message under `<state>/smtp/outbox/`. `refuseNextSend` makes the
 * next send a refusal (the "send fails" edge case). A password starting
 * `wrong-smtp` (or exactly `wrong`) is refused at login.
 */
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
	type MailLogin,
	MailLoginError,
	type MailSender,
} from "../externals/types";
import { CallLog, ensureDir, writeJson } from "./state.server";

export interface SmtpRecord {
	at: string;
	host: string;
	username: string;
	messageId: string;
	gmailThreadId: string | null;
	file: string;
	outcome: "sent" | "refused";
}

const REFUSAL = "550 5.7.1 Message rejected by the fixture server";

function dir(stateDir: string): string {
	return join(stateDir, "smtp");
}

export function refuseNextSend(stateDir: string, message = REFUSAL): void {
	writeJson(join(dir(stateDir), "refuse-next.json"), { message });
}

export function readSmtpLog(stateDir: string): SmtpRecord[] {
	return new CallLog<SmtpRecord>(join(dir(stateDir), "sent.jsonl")).all();
}

/** The raw messages accepted so far, oldest first. */
export function readSmtpOutbox(
	stateDir: string,
): { file: string; raw: string }[] {
	const outbox = join(dir(stateDir), "outbox");
	if (!existsSync(outbox)) return [];
	return readdirSync(outbox)
		.filter((f) => f.endsWith(".eml"))
		.sort()
		.map((file) => ({ file, raw: readFileSync(join(outbox, file), "utf8") }));
}

export function createFixtureSmtp(
	stateDir: string,
): (login: MailLogin) => MailSender {
	const log = new CallLog<SmtpRecord>(join(dir(stateDir), "sent.jsonl"));
	return (login) => {
		function checkLogin(): void {
			if (login.host.startsWith("unreachable"))
				throw new MailLoginError(
					"smtp",
					`connect ECONNREFUSED ${login.host}:${login.port}`,
				);
			if (login.password === "wrong" || login.password.startsWith("wrong-smtp"))
				throw new MailLoginError(
					"smtp",
					"535 5.7.8 Error: authentication failed",
				);
		}
		return {
			async verify() {
				checkLogin();
			},
			async send(mail) {
				checkLogin();
				const at = new Date().toISOString();
				const refuseFile = join(dir(stateDir), "refuse-next.json");
				if (existsSync(refuseFile)) {
					const { message } = JSON.parse(readFileSync(refuseFile, "utf8")) as {
						message: string;
					};
					rmSync(refuseFile, { force: true });
					log.append({
						at,
						host: login.host,
						username: login.username,
						messageId: mail.messageId,
						gmailThreadId: mail.gmailThreadId ?? null,
						file: "",
						outcome: "refused",
					});
					return { ok: false, error: message };
				}
				const outbox = ensureDir(join(dir(stateDir), "outbox"));
				// Numbered in send order; the random part keeps two processes apart.
				const seq = readdirSync(outbox).length + 1;
				const file = `${String(seq).padStart(6, "0")}-${crypto.randomUUID()}.eml`;
				writeFileSync(join(outbox, file), mail.raw);
				log.append({
					at,
					host: login.host,
					username: login.username,
					messageId: mail.messageId,
					gmailThreadId: mail.gmailThreadId ?? null,
					file,
					outcome: "sent",
				});
				return { ok: true, providerId: file };
			},
		};
	};
}
