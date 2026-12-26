/**
 * Gmail as a MailReader and a MailSender, over the GoogleApi (research R1).
 * Live reads use `users.history.list` from the stored historyId; when
 * Google answers 404 (the id expired) the poll falls back to
 * `users.messages.list` with `after:<epoch of the last poll>`. The History
 * Scan lists `in:inbox after:YYYY/MM/DD` newest first, one page per call,
 * and resumes from Google's page token. Sending uses `users.messages.send`
 * with the thread's id, so the reply lands in the same Gmail thread.
 *
 * A refused or revoked refresh token is a MailLoginError: the poll marks
 * the mailbox `error` and Settings offers to reconnect.
 */
import { parseRawMessage } from "../externals/parse-mail.server";
import {
	type GmailMessageRef,
	type GoogleApi,
	GoogleApiError,
	type HistoryPage,
	MailLoginError,
	type MailReader,
	type MailSender,
	type RawMessage,
	type ReadNewResult,
} from "../externals/types";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Pages of history or fallback listing one poll reads at most. */
const MAX_PAGES = 20;

const RECONNECT =
	"Google access was revoked or has expired. Reconnect Gmail in Settings.";

/** Whether Google refused the refresh token itself (not a passing failure). */
export function isRevokedGrant(err: unknown): boolean {
	return (
		err instanceof GoogleApiError &&
		(err.status === 401 || (err.status === 400 && err.code === "invalid_grant"))
	);
}

/** `after:2026/09/01`, the form the History Scan lists with. */
export function gmailDate(date: Date): string {
	const y = date.getUTCFullYear();
	const m = String(date.getUTCMonth() + 1).padStart(2, "0");
	const d = String(date.getUTCDate()).padStart(2, "0");
	return `${y}/${m}/${d}`;
}

/** One lazily refreshed access token per reader or sender. */
function accessTokens(
	google: GoogleApi,
	refreshToken: string,
	protocol: "imap" | "smtp",
): () => Promise<string> {
	let token: Promise<string> | null = null;
	return () => {
		token ??= google.refreshAccessToken(refreshToken).catch((err: unknown) => {
			token = null;
			if (isRevokedGrant(err)) throw new MailLoginError(protocol, RECONNECT);
			throw err;
		});
		return token;
	};
}

async function load(
	google: GoogleApi,
	accessToken: string,
	refs: readonly GmailMessageRef[],
): Promise<RawMessage[]> {
	const out: RawMessage[] = [];
	for (const ref of refs) {
		let message: Awaited<ReturnType<GoogleApi["getMessage"]>>;
		try {
			message = await google.getMessage(accessToken, ref.id, "raw");
		} catch (err) {
			// Deleted between the listing and the fetch.
			if (err instanceof GoogleApiError && err.status === 404) continue;
			throw err;
		}
		if (!message.raw) continue;
		out.push(
			await parseRawMessage(Buffer.from(message.raw, "base64url"), {
				gmailId: message.id,
				gmailThreadId: message.threadId,
				receivedAt: new Date(Number(message.internalDate)),
			}),
		);
	}
	return out;
}

export function createGmailReader(
	google: GoogleApi,
	refreshToken: string,
	now: () => Date = () => new Date(),
): MailReader {
	const access = accessTokens(google, refreshToken, "imap");

	async function listAfter(
		token: string,
		q: string,
	): Promise<GmailMessageRef[]> {
		const refs: GmailMessageRef[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const answer = await google.listMessages(token, {
				q,
				...(pageToken ? { pageToken } : {}),
			});
			refs.push(...answer.messages);
			if (!answer.nextPageToken) break;
			pageToken = answer.nextPageToken;
		}
		return refs;
	}

	return {
		async verify() {
			const profile = await google.getProfile(await access());
			return {
				sentFolder: null,
				position: {
					kind: "gmail",
					historyId: profile.historyId,
					lastPolledAt: null,
				},
			};
		},

		async readNew(position): Promise<ReadNewResult> {
			if (position.kind !== "gmail")
				throw new Error("a Gmail mailbox reads Gmail positions only");
			const token = await access();
			let refs: GmailMessageRef[] | null = null;
			let historyId: string | null = null;
			if (position.historyId) {
				try {
					const added = new Map<string, GmailMessageRef>();
					let pageToken: string | undefined;
					for (let page = 0; page < MAX_PAGES; page++) {
						const answer = await google.listHistory(token, {
							startHistoryId: position.historyId,
							...(pageToken ? { pageToken } : {}),
						});
						for (const ref of answer.added) added.set(ref.id, ref);
						historyId = answer.historyId;
						if (!answer.nextPageToken) break;
						pageToken = answer.nextPageToken;
					}
					refs = [...added.values()];
				} catch (err) {
					// 404: the historyId expired; list by date instead.
					if (!(err instanceof GoogleApiError && err.status === 404)) throw err;
					refs = null;
				}
			}
			if (refs === null) {
				const since =
					position.lastPolledAt ?? new Date(now().getTime() - DAY_MS);
				refs = await listAfter(
					token,
					`in:inbox after:${Math.floor(since.getTime() / 1000)}`,
				);
				historyId = (await google.getProfile(token)).historyId;
			}
			const messages = await load(google, token, refs);
			messages.sort((a, b) => a.date.getTime() - b.date.getTime());
			return {
				messages,
				position: {
					kind: "gmail",
					historyId: historyId ?? position.historyId,
					lastPolledAt: position.lastPolledAt,
				},
			};
		},

		async readHistory(since, cursor, pageSize): Promise<HistoryPage> {
			const token = await access();
			const pageToken = cursor?.kind === "gmail" ? cursor.pageToken : undefined;
			const answer = await google.listMessages(token, {
				q: `in:inbox after:${gmailDate(since)}`,
				maxResults: pageSize,
				...(pageToken ? { pageToken } : {}),
			});
			const messages = (await load(google, token, answer.messages))
				.filter((m) => m.date >= since)
				.sort((a, b) => b.date.getTime() - a.date.getTime());
			return {
				messages,
				cursor: answer.nextPageToken
					? { kind: "gmail", pageToken: answer.nextPageToken }
					: null,
			};
		},

		async findSentByMessageId(messageId) {
			const answer = await google.listMessages(await access(), {
				q: `rfc822msgid:${messageId}`,
				maxResults: 1,
			});
			return answer.messages.length > 0;
		},

		// Gmail files what users.messages.send sends in Sent itself.
		async appendSent() {},
	};
}

export function createGmailSender(
	google: GoogleApi,
	refreshToken: string,
): MailSender {
	const access = accessTokens(google, refreshToken, "smtp");
	return {
		async verify() {
			await access();
		},
		async send(mail) {
			const token = await access();
			try {
				const sent = await google.sendMessage(token, {
					raw: Buffer.from(mail.raw).toString("base64url"),
					...(mail.gmailThreadId ? { threadId: mail.gmailThreadId } : {}),
				});
				return { ok: true, providerId: sent.id };
			} catch (err) {
				if (isRevokedGrant(err)) throw new MailLoginError("smtp", RECONNECT);
				if (err instanceof GoogleApiError && err.status < 500)
					return { ok: false, error: err.message };
				// A 5xx may come after Gmail took the message. A plain Error, so
				// sendDraft does not read it as a refusal and reconcile settles it.
				if (err instanceof GoogleApiError)
					throw new Error(`Gmail answered ${err.status}: ${err.message}`);
				throw err;
			}
		},
	};
}
