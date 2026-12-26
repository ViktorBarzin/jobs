/**
 * The fixture Google (test only): a GoogleApi over JSON shaped like the
 * REST reference (research R1), never calling Google.
 *
 * - Grants: an authorization `code` maps to an account (`sub`, `email`, the
 *   granted `scopes`, a refresh token). Defaults come from
 *   `src/server/fakes/__fixtures__/google/accounts.json`; tests add more
 *   with `seedGoogleAccount`. An unknown code answers 400 invalid_grant.
 * - Mail: each account's Gmail lives under `<state>/google/mail/<email>/`;
 *   `dropGmailMessage` adds a corpus mail, `expireGmailHistory` makes the
 *   stored historyId answer 404.
 * - Every token exchange, revoke and messages.send (with its threadId and
 *   raw MIME) is recorded (`readGoogleCalls`). A revoked refresh token
 *   answers invalid_grant afterwards.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseRawMessage } from "../externals/parse-mail.server";
import {
	type GmailMessage,
	type GmailMessageRef,
	type GoogleApi,
	GoogleApiError,
} from "../externals/types";
import { corpusSource, type PrepareOptions, prepareEml } from "./corpus.server";
import {
	CallLog,
	ensureDir,
	fixtureFiles,
	readJson,
	writeJson,
} from "./state.server";

export const GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";

export interface FakeGoogleAccount {
	code: string;
	sub: string;
	email: string;
	scopes: string[];
	/** Null: Google returns no refresh token for this grant. */
	refreshToken: string | null;
}

export type GoogleCallRecord =
	| {
			at: string;
			type: "token";
			code: string;
			codeVerifier: string;
			redirectUri: string;
			ok: boolean;
	  }
	| { at: string; type: "revoke"; token: string }
	| { at: string; type: "refresh"; refreshToken: string; ok: boolean }
	| {
			at: string;
			type: "send";
			email: string;
			threadId: string | null;
			raw: string;
			id: string;
	  };

interface StoredMessage {
	id: string;
	threadId: string;
	historyId: number;
	internalDate: string;
	labelIds: string[];
	messageId: string | null;
}

interface MailIndex {
	historyId: number;
	/** history.list below this answers 404. */
	minHistoryId: number;
	messages: StoredMessage[];
}

function root(stateDir: string): string {
	return join(stateDir, "google");
}

function accountsFile(stateDir: string): string {
	return join(root(stateDir), "accounts.json");
}

function defaultAccounts(): FakeGoogleAccount[] {
	return fixtureFiles("server/fakes/__fixtures__/google/accounts.json").flatMap(
		(file) =>
			(
				JSON.parse(readFileSync(file, "utf8")) as {
					accounts: FakeGoogleAccount[];
				}
			).accounts,
	);
}

function accounts(stateDir: string): FakeGoogleAccount[] {
	return [
		...readJson<FakeGoogleAccount[]>(accountsFile(stateDir), []),
		...defaultAccounts(),
	];
}

export function seedGoogleAccount(
	stateDir: string,
	account: FakeGoogleAccount,
): void {
	const seeded = readJson<FakeGoogleAccount[]>(accountsFile(stateDir), []);
	writeJson(accountsFile(stateDir), [
		account,
		...seeded.filter((a) => a.code !== account.code),
	]);
}

function mailDir(stateDir: string, email: string): string {
	return join(root(stateDir), "mail", email.toLowerCase());
}

function index(stateDir: string, email: string): MailIndex {
	return readJson<MailIndex>(join(mailDir(stateDir, email), "index.json"), {
		historyId: 1000,
		minHistoryId: 0,
		messages: [],
	});
}

function saveIndex(stateDir: string, email: string, value: MailIndex): void {
	writeJson(join(mailDir(stateDir, email), "index.json"), value);
}

function hexId(): string {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

async function store(
	stateDir: string,
	email: string,
	raw: string,
	options: { threadId?: string; labelIds: string[]; at: Date },
): Promise<StoredMessage> {
	const idx = index(stateDir, email);
	const parsed = await parseRawMessage(raw);
	const id = hexId();
	const threadId =
		options.threadId ??
		idx.messages.find(
			(m) =>
				m.messageId !== null &&
				(parsed.references.includes(m.messageId) ||
					parsed.inReplyTo === m.messageId),
		)?.threadId ??
		id;
	idx.historyId += 1;
	const stored: StoredMessage = {
		id,
		threadId,
		historyId: idx.historyId,
		internalDate: String(
			(parsed.date.getTime() > 0 ? parsed.date : options.at).getTime(),
		),
		labelIds: options.labelIds,
		messageId: parsed.messageId,
	};
	ensureDir(mailDir(stateDir, email));
	writeFileSync(join(mailDir(stateDir, email), `${id}.eml`), raw);
	idx.messages.push(stored);
	saveIndex(stateDir, email, idx);
	return stored;
}

/** Drops a corpus mail into a fake Gmail inbox; returns its id and threadId. */
export async function dropGmailMessage(
	stateDir: string,
	email: string,
	name: string,
	options: PrepareOptions & { threadId?: string },
): Promise<GmailMessageRef> {
	const stored = await store(
		stateDir,
		email,
		prepareEml(corpusSource(name), options),
		{
			...(options.threadId ? { threadId: options.threadId } : {}),
			labelIds: ["INBOX", "UNREAD"],
			at: options.now,
		},
	);
	return { id: stored.id, threadId: stored.threadId };
}

/** Makes every historyId issued so far too old: history.list answers 404. */
export function expireGmailHistory(stateDir: string, email: string): void {
	const idx = index(stateDir, email);
	saveIndex(stateDir, email, { ...idx, minHistoryId: idx.historyId + 1 });
}

export function readGoogleCalls(stateDir: string): GoogleCallRecord[] {
	return new CallLog<GoogleCallRecord>(
		join(root(stateDir), "calls.jsonl"),
	).all();
}

function revokedFile(stateDir: string): string {
	return join(root(stateDir), "revoked.json");
}

function emailOf(accessToken: string): string {
	const prefix = "fixture-access:";
	if (!accessToken.startsWith(prefix))
		throw new GoogleApiError(401, "invalid_token", "Invalid Credentials");
	return accessToken.slice(prefix.length);
}

/** `after:2026/09/01`, `after:<epoch seconds>`, `before:...`, `rfc822msgid:<id>`, `in:sent`, `in:inbox`. */
function matcher(q: string | undefined): (m: StoredMessage) => boolean {
	const tests: ((m: StoredMessage) => boolean)[] = [];
	for (const term of (q ?? "").split(/\s+/).filter(Boolean)) {
		const [op, ...rest] = term.split(":");
		const value = rest.join(":");
		const when = (v: string) =>
			/^\d+$/.test(v)
				? Number(v) * 1000
				: Date.parse(`${v.replace(/\//g, "-")}T00:00:00Z`);
		if (op === "after") {
			const t = when(value);
			tests.push((m) => Number(m.internalDate) >= t);
		} else if (op === "before") {
			const t = when(value);
			tests.push((m) => Number(m.internalDate) < t);
		} else if (op === "rfc822msgid") {
			const id = value.replace(/^<|>$/g, "");
			tests.push((m) => m.messageId === id);
		} else if (op === "in") {
			const label = value.toUpperCase();
			tests.push((m) => m.labelIds.includes(label));
		} else
			throw new GoogleApiError(
				400,
				"invalidArgument",
				`fixture q does not know ${term}`,
			);
	}
	return (m) => tests.every((t) => t(m));
}

export function createFixtureGoogle(stateDir: string): GoogleApi {
	const log = new CallLog<GoogleCallRecord>(
		join(root(stateDir), "calls.jsonl"),
	);
	const at = () => new Date().toISOString();

	function load(
		email: string,
		id: string,
	): { stored: StoredMessage; raw: string } {
		const stored = index(stateDir, email).messages.find((m) => m.id === id);
		if (!stored)
			throw new GoogleApiError(
				404,
				"notFound",
				"Requested entity was not found.",
			);
		const raw = readFileSync(
			join(mailDir(stateDir, email), `${id}.eml`),
			"utf8",
		);
		return { stored, raw };
	}

	return {
		async exchangeCode({ code, codeVerifier, redirectUri }) {
			const account = accounts(stateDir).find((a) => a.code === code);
			log.append({
				at: at(),
				type: "token",
				code,
				codeVerifier,
				redirectUri,
				ok: Boolean(account),
			});
			if (!account)
				throw new GoogleApiError(400, "invalid_grant", "Malformed auth code.");
			return {
				accessToken: `fixture-access:${account.email}`,
				refreshToken: account.refreshToken,
				scopes: account.scopes,
				idToken: { sub: account.sub, email: account.email },
			};
		},
		async refreshAccessToken(refreshToken) {
			const revoked = readJson<string[]>(revokedFile(stateDir), []);
			const account = accounts(stateDir).find(
				(a) => a.refreshToken === refreshToken,
			);
			const ok = Boolean(account) && !revoked.includes(refreshToken);
			log.append({ at: at(), type: "refresh", refreshToken, ok });
			if (!account || !ok)
				throw new GoogleApiError(
					400,
					"invalid_grant",
					"Token has been expired or revoked.",
				);
			return `fixture-access:${account.email}`;
		},
		async revoke(token) {
			log.append({ at: at(), type: "revoke", token });
			const revoked = readJson<string[]>(revokedFile(stateDir), []);
			writeJson(revokedFile(stateDir), [...revoked, token]);
		},
		async getProfile(accessToken) {
			const email = emailOf(accessToken);
			return {
				emailAddress: email,
				historyId: String(index(stateDir, email).historyId),
			};
		},
		async listMessages(accessToken, query) {
			const email = emailOf(accessToken);
			const all = index(stateDir, email)
				.messages.filter(matcher(query.q))
				.sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
			const start = Number(query.pageToken ?? "0");
			const size = query.maxResults ?? 100;
			const page = all.slice(start, start + size);
			return {
				messages: page.map(({ id, threadId }) => ({ id, threadId })),
				nextPageToken: start + size < all.length ? String(start + size) : null,
			};
		},
		async listHistory(accessToken, query) {
			const email = emailOf(accessToken);
			const idx = index(stateDir, email);
			const start = Number(query.startHistoryId);
			if (!Number.isFinite(start) || start < idx.minHistoryId)
				throw new GoogleApiError(
					404,
					"notFound",
					"Requested entity was not found.",
				);
			return {
				added: idx.messages
					.filter((m) => m.historyId > start && m.labelIds.includes("INBOX"))
					.map(({ id, threadId }) => ({ id, threadId })),
				historyId: String(idx.historyId),
				nextPageToken: null,
			};
		},
		async getMessage(accessToken, id, format): Promise<GmailMessage> {
			const email = emailOf(accessToken);
			const { stored, raw } = load(email, id);
			const parsedHeaders =
				format === "metadata"
					? (raw
							.split(/\r?\n\r?\n/, 1)[0]
							?.replace(/\r?\n[ \t]+/g, " ")
							.split(/\r?\n/)
							.filter((line) => line.includes(":"))
							.map((line) => ({
								name: line.slice(0, line.indexOf(":")),
								value: line.slice(line.indexOf(":") + 1).trim(),
							})) ?? [])
					: [];
			return {
				id: stored.id,
				threadId: stored.threadId,
				historyId: String(stored.historyId),
				internalDate: stored.internalDate,
				labelIds: stored.labelIds,
				raw: format === "raw" ? Buffer.from(raw).toString("base64url") : null,
				headers: parsedHeaders,
			};
		},
		async sendMessage(accessToken, message) {
			const email = emailOf(accessToken);
			const raw = Buffer.from(message.raw, "base64url").toString("utf8");
			const stored = await store(stateDir, email, raw, {
				...(message.threadId ? { threadId: message.threadId } : {}),
				labelIds: ["SENT"],
				at: new Date(),
			});
			log.append({
				at: at(),
				type: "send",
				email,
				threadId: message.threadId ?? null,
				raw,
				id: stored.id,
			});
			return { id: stored.id, threadId: stored.threadId };
		},
	};
}

/** For tests: whether a refresh token was revoked. */
export function isRevoked(stateDir: string, token: string): boolean {
	return (
		existsSync(revokedFile(stateDir)) &&
		readJson<string[]>(revokedFile(stateDir), []).includes(token)
	);
}
