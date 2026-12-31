/**
 * The IMAP MailReader (research R2) on imapflow. One short connection per
 * call, no IDLE; `INBOX` is opened read-only and bodies are fetched with
 * BODY.PEEK, so nothing is marked read. The reader collects UIDs first and
 * fetches sources in a second command (imapflow: no other command inside a
 * fetch loop).
 *
 * The reader's logic runs over `ImapSession`, a small seam that the
 * imapflow adapter fills, so it is tested against a recorded fake session.
 */
import { ImapFlow } from "imapflow";

import { parseRawMessage } from "../externals/parse-mail.server";
import {
	type HistoryPage,
	type ImapLogin,
	MailLoginError,
	type MailPosition,
	type MailReader,
	type RawMessage,
	type ReadNewResult,
} from "../externals/types";

/** At most this many new messages per poll; the rest wait for the next one. */
export const MAX_NEW_PER_POLL = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 30_000;

export interface ImapSearch {
	/** A UID range such as `42:*`. */
	uid?: string;
	since?: Date;
	header?: Record<string, string>;
}

export interface ImapFetched {
	uid: number;
	source: Uint8Array;
	internalDate: Date | null;
}

/** What the reader needs from one logged-in IMAP connection. */
export interface ImapSession {
	listFolders(): Promise<{ path: string; specialUse: string | null }[]>;
	open(path: string): Promise<{ uidValidity: number; uidNext: number }>;
	searchUids(query: ImapSearch): Promise<number[]>;
	fetchSources(uids: readonly number[]): Promise<ImapFetched[]>;
	append(path: string, raw: Uint8Array): Promise<void>;
	close(): Promise<void>;
}

/**
 * Connects and logs in; throws MailLoginError only when the server refuses
 * the login. Any other failure (the server down or unreachable, a timeout)
 * throws as it is, so the poll fails and the next one tries again.
 */
export type ImapConnect = (login: ImapLogin) => Promise<ImapSession>;

function messageOf(err: unknown): string {
	if (err instanceof Error) {
		const response = (err as Error & { responseText?: unknown }).responseText;
		return typeof response === "string" && response
			? response
			: err.message || err.name;
	}
	return String(err);
}

/** The imapflow adapter: implicit TLS on 993, STARTTLS required on any other port. */
export const imapflowConnect: ImapConnect = async (login) => {
	const implicitTls = login.port === 993;
	const client = new ImapFlow({
		host: login.host,
		port: login.port,
		secure: implicitTls,
		...(implicitTls ? {} : { doSTARTTLS: true }),
		servername: login.servername,
		tls: { servername: login.servername },
		auth: { user: login.username, pass: login.password },
		logger: false,
		disableAutoIdle: true,
		connectionTimeout: TIMEOUT_MS,
		greetingTimeout: TIMEOUT_MS,
		socketTimeout: TIMEOUT_MS * 2,
	});
	client.on("error", () => {
		// A dropped socket; the pending command rejects with the cause.
	});
	try {
		await client.connect();
	} catch (err) {
		client.close();
		if (
			(err as { authenticationFailed?: unknown }).authenticationFailed === true
		)
			throw new MailLoginError("imap", messageOf(err));
		throw err;
	}
	return {
		async listFolders() {
			const folders = await client.list();
			return folders.map((f) => ({
				path: f.path,
				specialUse: f.specialUse ?? null,
			}));
		},
		async open(path) {
			const box = await client.mailboxOpen(path, { readOnly: true });
			return { uidValidity: Number(box.uidValidity), uidNext: box.uidNext };
		},
		async searchUids(query) {
			const found = await client.search(query, { uid: true });
			return Array.isArray(found) ? found : [];
		},
		async fetchSources(uids) {
			if (uids.length === 0) return [];
			const fetched = await client.fetchAll(
				uids.join(","),
				{ uid: true, source: true, internalDate: true },
				{ uid: true },
			);
			return fetched.flatMap((m) =>
				m.source
					? [
							{
								uid: m.uid,
								source: new Uint8Array(m.source),
								internalDate:
									m.internalDate === undefined
										? null
										: new Date(m.internalDate),
							},
						]
					: [],
			);
		},
		async append(path, raw) {
			await client.append(path, Buffer.from(raw), ["\\Seen"]);
		},
		async close() {
			try {
				await client.logout();
			} catch {
				client.close();
			}
		},
	};
};

async function parseAll(
	fetched: readonly ImapFetched[],
	uidValidity: number,
): Promise<RawMessage[]> {
	const out: RawMessage[] = [];
	for (const m of fetched)
		out.push(
			await parseRawMessage(m.source, {
				imapUid: m.uid,
				uidValidity,
				...(m.internalDate ? { receivedAt: m.internalDate } : {}),
			}),
		);
	return out;
}

export function createImapReaderWith(
	connect: ImapConnect,
	login: ImapLogin,
	now: () => Date = () => new Date(),
): MailReader {
	async function session<T>(work: (s: ImapSession) => Promise<T>): Promise<T> {
		const s = await connect(login);
		try {
			return await work(s);
		} finally {
			await s.close();
		}
	}

	return {
		verify: () =>
			session(async (s) => {
				const folders = await s.listFolders();
				const sent = folders.find((f) => f.specialUse === "\\Sent")?.path;
				const box = await s.open("INBOX");
				const position: MailPosition = {
					kind: "imap",
					uidValidity: box.uidValidity,
					lastUid: Math.max(0, box.uidNext - 1),
					lastPolledAt: null,
				};
				return { sentFolder: sent ?? null, position };
			}),

		readNew: (position) =>
			session(async (s): Promise<ReadNewResult> => {
				if (position.kind !== "imap")
					throw new Error("an IMAP mailbox reads IMAP positions only");
				const box = await s.open("INBOX");
				const sameBox =
					position.uidValidity === box.uidValidity && position.lastUid !== null;
				const after = sameBox ? (position.lastUid ?? 0) : 0;
				let uids = sameBox
					? (await s.searchUids({ uid: `${after + 1}:*` })).filter(
							(uid) => uid > after,
						)
					: await s.searchUids({
							since:
								position.lastPolledAt ?? new Date(now().getTime() - DAY_MS),
						});
				uids = [...new Set(uids)].sort((a, b) => a - b);
				const capped = uids.length > MAX_NEW_PER_POLL;
				const take = uids.slice(0, MAX_NEW_PER_POLL);
				const messages = await parseAll(
					await s.fetchSources(take),
					box.uidValidity,
				);
				messages.sort((a, b) => (a.imapUid ?? 0) - (b.imapUid ?? 0));
				const lastTaken = take.at(-1) ?? after;
				const lastUid = capped
					? lastTaken
					: Math.max(lastTaken, box.uidNext - 1, after);
				return {
					messages,
					position: {
						kind: "imap",
						uidValidity: box.uidValidity,
						lastUid,
						lastPolledAt: position.lastPolledAt,
					},
				};
			}),

		readHistory: (since, cursor, pageSize) =>
			session(async (s): Promise<HistoryPage> => {
				const box = await s.open("INBOX");
				const below =
					cursor?.kind === "imap" && cursor.uidValidity === box.uidValidity
						? cursor.lastUid
						: Number.POSITIVE_INFINITY;
				const uids = [...new Set(await s.searchUids({ since }))]
					.filter((uid) => uid < below)
					.sort((a, b) => b - a);
				const page = uids.slice(0, pageSize);
				const messages = (
					await parseAll(await s.fetchSources(page), box.uidValidity)
				)
					// SEARCH SINCE has day granularity; keep the exact range.
					.filter((m) => m.date >= since)
					.sort((a, b) => (b.imapUid ?? 0) - (a.imapUid ?? 0));
				const lowest = page.at(-1);
				return {
					messages,
					cursor:
						uids.length > pageSize && lowest !== undefined
							? { kind: "imap", uidValidity: box.uidValidity, lastUid: lowest }
							: null,
				};
			}),

		findSentByMessageId: (messageId) =>
			session(async (s) => {
				if (!login.sentFolder) return false;
				await s.open(login.sentFolder);
				const found = await s.searchUids({
					header: { "message-id": messageId },
				});
				return found.length > 0;
			}),

		appendSent: (raw) =>
			session(async (s) => {
				if (!login.sentFolder) return;
				await s.append(login.sentFolder, raw);
			}),
	};
}

/** The real IMAP MailReader that externals() hands out outside fake mode. */
export function createImapReader(login: ImapLogin): MailReader {
	return createImapReaderWith(imapflowConnect, login);
}
