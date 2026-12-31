/**
 * The IMAP MailReader against a recorded fake session (no server), and the
 * imapflow adapter's error mapping against a closed local port. Zero live
 * calls.
 */
import { describe, expect, test } from "bun:test";
import { createServer } from "node:net";
import { MailLoginError } from "../externals/types";
import { corpusSource, prepareEml } from "../fakes/corpus.server";
import {
	createImapReaderWith,
	type ImapFetched,
	type ImapSearch,
	type ImapSession,
	imapflowConnect,
	MAX_NEW_PER_POLL,
} from "./imap.server";

const NOW = new Date("2026-12-26T12:00:00Z");
const LOGIN = {
	host: "203.0.113.10",
	port: 993,
	servername: "imap.example.com",
	username: "alex",
	password: "app-password",
	sentFolder: "Sent Items",
};

interface FakeBox {
	uidValidity: number;
	messages: Map<number, { source: string; date: Date; messageId: string }>;
}

/** A fake session over in-memory folders; records every command. */
function fakeServer(folders: Record<string, FakeBox>) {
	const log: string[] = [];
	let open: FakeBox | null = null;
	const connect = async (): Promise<ImapSession> => {
		log.push("connect");
		return {
			async listFolders() {
				log.push("list");
				return [
					{ path: "INBOX", specialUse: "\\Inbox" },
					{ path: "Sent Items", specialUse: "\\Sent" },
					{ path: "Junk", specialUse: "\\Junk" },
				];
			},
			async open(path) {
				log.push(`open ${path}`);
				const box = folders[path];
				if (!box) throw new Error(`no folder ${path}`);
				open = box;
				const uids = [...box.messages.keys()];
				return {
					uidValidity: box.uidValidity,
					uidNext: (uids.length ? Math.max(...uids) : 0) + 1,
				};
			},
			async searchUids(query: ImapSearch) {
				log.push(`search ${JSON.stringify(query)}`);
				if (!open) throw new Error("no folder open");
				const all = [...open.messages.entries()];
				if (query.uid) {
					const from = Number(query.uid.split(":")[0]);
					const max = Math.max(...all.map(([uid]) => uid));
					// IMAP: n:* always includes the highest UID.
					return all
						.map(([uid]) => uid)
						.filter((uid) => uid >= from || uid === max);
				}
				if (query.since) {
					const since = query.since;
					const day = Date.UTC(
						since.getUTCFullYear(),
						since.getUTCMonth(),
						since.getUTCDate(),
					);
					return all
						.filter(([, m]) => m.date.getTime() >= day)
						.map(([uid]) => uid);
				}
				if (query.header) {
					const id = query.header["message-id"];
					return all.filter(([, m]) => m.messageId === id).map(([uid]) => uid);
				}
				return [];
			},
			async fetchSources(uids) {
				log.push(`fetch ${uids.join(",")}`);
				if (!open) throw new Error("no folder open");
				const box = open;
				return uids.flatMap((uid): ImapFetched[] => {
					const m = box.messages.get(uid);
					return m
						? [
								{
									uid,
									source: new TextEncoder().encode(m.source),
									internalDate: m.date,
								},
							]
						: [];
				});
			},
			async append(path, raw) {
				log.push(`append ${path} ${raw.length}`);
			},
			async close() {
				log.push("logout");
			},
		};
	};
	return { connect, log };
}

function mail(name: string, daysAgo: number) {
	const source = prepareEml(corpusSource(name), { now: NOW, daysAgo });
	return {
		source,
		date: new Date(NOW.getTime() - daysAgo * 86_400_000),
		messageId: `${name}@fixtures.jobs.example`,
	};
}

function inbox(...entries: [number, string, number][]): FakeBox {
	return {
		uidValidity: 42,
		messages: new Map(
			entries.map(([uid, name, days]) => [uid, mail(name, days)]),
		),
	};
}

describe("the IMAP reader", () => {
	test("verify finds \\Sent and starts live polling at the end of INBOX", async () => {
		const server = fakeServer({
			INBOX: inbox([1, "noise-friend", 3], [7, "agency-band-gbp", 0]),
		});
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		expect(await reader.verify()).toEqual({
			sentFolder: "Sent Items",
			position: {
				kind: "imap",
				uidValidity: 42,
				lastUid: 7,
				lastPolledAt: null,
			},
		});
		expect(server.log.at(-1)).toBe("logout");
	});

	test("mailbox.poll: reads only UIDs past the stored one, UIDs first and bodies second, nothing marked read", async () => {
		const server = fakeServer({
			INBOX: inbox(
				[1, "noise-friend", 3],
				[2, "agency-band-gbp", 0],
				[3, "in-house-band-gbp", 0],
			),
		});
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		const result = await reader.readNew({
			kind: "imap",
			uidValidity: 42,
			lastUid: 1,
			lastPolledAt: null,
		});
		expect(result.messages.map((m) => [m.imapUid, m.key])).toEqual([
			[2, "agency-band-gbp@fixtures.jobs.example"],
			[3, "in-house-band-gbp@fixtures.jobs.example"],
		]);
		expect(result.position).toMatchObject({ uidValidity: 42, lastUid: 3 });
		expect(server.log).toEqual([
			"connect",
			"open INBOX",
			'search {"uid":"2:*"}',
			"fetch 2,3",
			"logout",
		]);

		// Nothing new: `4:*` still answers the highest UID, which is skipped.
		const again = await reader.readNew(result.position);
		expect(again.messages).toEqual([]);
		expect(again.position.kind === "imap" && again.position.lastUid).toBe(3);
	});

	test("a changed UIDVALIDITY reads by date since the last poll", async () => {
		const server = fakeServer({
			INBOX: inbox([1, "noise-friend", 3], [2, "agency-band-gbp", 0]),
		});
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		const result = await reader.readNew({
			kind: "imap",
			uidValidity: 41,
			lastUid: 900,
			lastPolledAt: new Date(NOW.getTime() - 3_600_000),
		});
		expect(result.messages.map((m) => m.imapUid)).toEqual([2]);
		expect(result.position).toMatchObject({ uidValidity: 42, lastUid: 2 });
	});

	test(`at most ${MAX_NEW_PER_POLL} new messages per poll; the rest wait`, async () => {
		const many: [number, string, number][] = [];
		for (let uid = 1; uid <= MAX_NEW_PER_POLL + 5; uid++)
			many.push([uid, "noise-friend", 0]);
		const server = fakeServer({ INBOX: inbox(...many) });
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		const result = await reader.readNew({
			kind: "imap",
			uidValidity: 42,
			lastUid: 0,
			lastPolledAt: null,
		});
		expect(result.messages).toHaveLength(MAX_NEW_PER_POLL);
		expect(result.position.kind === "imap" && result.position.lastUid).toBe(
			MAX_NEW_PER_POLL,
		);
	});

	test("history.scan: pages newest first down to `since`, resuming below the cursor", async () => {
		const server = fakeServer({
			INBOX: inbox(
				[1, "history-120d", 120],
				[2, "history-80d", 80],
				[3, "history-20d", 20],
				[4, "history-2d", 2],
			),
		});
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		const since = new Date("2026-09-26T12:00:00Z");
		const first = await reader.readHistory(since, null, 2);
		expect(first.messages.map((m) => m.imapUid)).toEqual([4, 3]);
		expect(first.cursor).toEqual({ kind: "imap", uidValidity: 42, lastUid: 3 });
		const second = await reader.readHistory(since, first.cursor, 2);
		expect(second.messages.map((m) => m.imapUid)).toEqual([2]);
		expect(second.cursor).toBeNull();
	});

	test("draft.reconcile and the Sent append use the \\Sent folder found at connect", async () => {
		const sent = inbox([5, "agency-band-gbp", 0]);
		const server = fakeServer({ INBOX: inbox(), "Sent Items": sent });
		const reader = createImapReaderWith(server.connect, LOGIN, () => NOW);
		expect(
			await reader.findSentByMessageId("agency-band-gbp@fixtures.jobs.example"),
		).toBe(true);
		expect(await reader.findSentByMessageId("other@x")).toBe(false);
		await reader.appendSent(new Uint8Array([1, 2, 3]));
		expect(server.log).toContain("append Sent Items 3");
	});

	test("the imapflow adapter throws a refused connection as it is, not as MailLoginError, so the poll fails and the next one tries again", async () => {
		// A local port that accepts nothing: no request leaves the machine.
		const port = await new Promise<number>((resolve) => {
			const probe = createServer();
			probe.listen(0, "127.0.0.1", () => {
				const address = probe.address();
				probe.close(() =>
					resolve(typeof address === "object" && address ? address.port : 1),
				);
			});
		});
		const error = await imapflowConnect({
			...LOGIN,
			host: "127.0.0.1",
			port,
			servername: "localhost",
		}).catch((err: unknown) => err);
		expect(error).not.toBeInstanceOf(MailLoginError);
		expect(String(error)).toContain("ECONNREFUSED");
	});
});
