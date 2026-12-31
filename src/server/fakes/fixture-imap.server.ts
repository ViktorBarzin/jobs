/**
 * The fixture IMAP mailbox (test only): a MailReader over `.eml` files, one
 * mailbox per username under `<state>/imap/<username>/` with `INBOX/` and
 * `Sent/` folders of `<uid>.eml` and a `meta.json` holding UIDVALIDITY and
 * the next UIDs. Tests drop corpus mails in with `dropEml`; appended sent
 * mail lands in `Sent/`, where reconcile finds it.
 *
 * Logins: a password starting `wrong-imap` (or exactly `wrong`) is refused,
 * and any host starting `unreachable` fails to connect (ECONNREFUSED), as a
 * server that is down does.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseRawMessage } from "../externals/parse-mail.server";
import {
	type ImapLogin,
	MailLoginError,
	type MailReader,
	type RawMessage,
} from "../externals/types";
import { corpusSource, type PrepareOptions, prepareEml } from "./corpus.server";
import { ensureDir, readJson, writeJson } from "./state.server";

type Folder = "INBOX" | "Sent";

interface Meta {
	uidValidity: number;
	nextUid: Record<Folder, number>;
}

const UID_VALIDITY = 1_700_000_000;

function boxDir(stateDir: string, username: string): string {
	return join(stateDir, "imap", username.toLowerCase());
}

function meta(stateDir: string, username: string): Meta {
	return readJson<Meta>(join(boxDir(stateDir, username), "meta.json"), {
		uidValidity: UID_VALIDITY,
		nextUid: { INBOX: 1, Sent: 1 },
	});
}

function saveMeta(stateDir: string, username: string, value: Meta): void {
	writeJson(join(boxDir(stateDir, username), "meta.json"), value);
}

/** Appends a raw message to a folder; returns its UID. */
export function appendRaw(
	stateDir: string,
	username: string,
	folder: Folder,
	raw: string | Uint8Array,
): number {
	const m = meta(stateDir, username);
	const uid = m.nextUid[folder];
	const dir = ensureDir(join(boxDir(stateDir, username), folder));
	writeFileSync(join(dir, `${uid}.eml`), raw);
	m.nextUid[folder] = uid + 1;
	saveMeta(stateDir, username, m);
	return uid;
}

/** Drops a corpus mail (by name) into a fake INBOX; returns its UID. */
export function dropEml(
	stateDir: string,
	username: string,
	name: string,
	options: PrepareOptions,
): number {
	return appendRaw(
		stateDir,
		username,
		"INBOX",
		prepareEml(corpusSource(name), options),
	);
}

/** Starts the mailbox over with a new UIDVALIDITY (the server renumbered). */
export function resetUidValidity(stateDir: string, username: string): void {
	const m = meta(stateDir, username);
	saveMeta(stateDir, username, { ...m, uidValidity: m.uidValidity + 1 });
}

function uids(stateDir: string, username: string, folder: Folder): number[] {
	const dir = join(boxDir(stateDir, username), folder);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((f) => f.endsWith(".eml"))
		.map((f) => Number(f.slice(0, -4)))
		.sort((a, b) => a - b);
}

function readMessage(
	stateDir: string,
	username: string,
	folder: Folder,
	uid: number,
): Promise<RawMessage> {
	const raw = readFileSync(
		join(boxDir(stateDir, username), folder, `${uid}.eml`),
	);
	return parseRawMessage(raw, {
		imapUid: uid,
		uidValidity: meta(stateDir, username).uidValidity,
	});
}

export function createFixtureImap(
	stateDir: string,
): (login: ImapLogin) => MailReader {
	return (login) => {
		const user = login.username.toLowerCase();
		function checkLogin(): void {
			// The host guard swaps the entered name for its address; servername keeps it.
			if (
				login.host.startsWith("unreachable") ||
				login.servername.startsWith("unreachable")
			)
				throw new Error(`connect ECONNREFUSED ${login.host}:${login.port}`);
			if (login.password === "wrong" || login.password.startsWith("wrong-imap"))
				throw new MailLoginError("imap", "Invalid credentials (Failure)");
		}
		async function all(folder: Folder): Promise<RawMessage[]> {
			const out: RawMessage[] = [];
			for (const uid of uids(stateDir, user, folder))
				out.push(await readMessage(stateDir, user, folder, uid));
			return out;
		}
		return {
			async verify() {
				checkLogin();
				ensureDir(join(boxDir(stateDir, user), "INBOX"));
				return {
					sentFolder: "Sent",
					position: {
						kind: "imap",
						uidValidity: meta(stateDir, user).uidValidity,
						lastUid: uids(stateDir, user, "INBOX").at(-1) ?? 0,
						lastPolledAt: null,
					},
				};
			},
			async readNew(position) {
				checkLogin();
				if (position.kind !== "imap")
					throw new Error("the fixture IMAP mailbox reads IMAP positions only");
				const m = meta(stateDir, user);
				const sameBox =
					position.uidValidity === m.uidValidity && position.lastUid !== null;
				const messages = (await all("INBOX")).filter((message) =>
					sameBox
						? (message.imapUid ?? 0) > (position.lastUid ?? 0)
						: position.lastPolledAt === null ||
							message.date >= position.lastPolledAt,
				);
				const last = uids(stateDir, user, "INBOX").at(-1) ?? 0;
				return {
					messages,
					position: {
						kind: "imap",
						uidValidity: m.uidValidity,
						lastUid: Math.max(last, sameBox ? (position.lastUid ?? 0) : 0),
						lastPolledAt: position.lastPolledAt,
					},
				};
			},
			async readHistory(since, cursor, pageSize) {
				checkLogin();
				const m = meta(stateDir, user);
				const below =
					cursor?.kind === "imap" && cursor.uidValidity === m.uidValidity
						? cursor.lastUid
						: Number.POSITIVE_INFINITY;
				const candidates = (await all("INBOX"))
					.filter(
						(message) =>
							(message.imapUid ?? 0) < below && message.date >= since,
					)
					.sort((a, b) => (b.imapUid ?? 0) - (a.imapUid ?? 0));
				const page = candidates.slice(0, pageSize);
				const lowest = page.at(-1)?.imapUid ?? null;
				return {
					messages: page,
					cursor:
						candidates.length > pageSize && lowest !== null
							? { kind: "imap", uidValidity: m.uidValidity, lastUid: lowest }
							: null,
				};
			},
			async findSentByMessageId(messageId) {
				checkLogin();
				return (await all("Sent")).some(
					(message) => message.messageId === messageId,
				);
			},
			async appendSent(raw) {
				checkLogin();
				appendRaw(stateDir, user, "Sent", raw);
			},
		};
	};
}

/** Every message in a fake folder, parsed, oldest first. */
export async function readFolder(
	stateDir: string,
	username: string,
	folder: Folder,
): Promise<RawMessage[]> {
	const out: RawMessage[] = [];
	for (const uid of uids(stateDir, username.toLowerCase(), folder))
		out.push(await readMessage(stateDir, username.toLowerCase(), folder, uid));
	return out;
}
