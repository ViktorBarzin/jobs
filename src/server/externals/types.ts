/**
 * The seams to everything outside Jobs: LLM back ends, Google, IMAP, SMTP,
 * plain HTTP (job boards, Frankfurter, changedetection), the noreply mailer
 * and the clock. Feature code depends on these types only; `externals()`
 * (index.server.ts) hands out the real clients, or the fixture fakes when
 * FAKE_EXTERNALS=fixtures. Every client makes one attempt per call and never
 * retries (budget rule).
 */
import type { z } from "zod";

import type { HistoryCursor } from "../db/schema.server";

// ---------------------------------------------------------------------------
// LLM (contracts/llm.md)

export type Purpose =
	| "classify"
	| "extract"
	| "follow_up"
	/** The model-written Probe Reply (`draft.probe-model-written`). */
	| "probe"
	| "research"
	| "key_check"
	/** One Setup Interview round (spec 002 contracts/interview.md). */
	| "interview";

export type LlmErrorClass =
	| "auth"
	| "payment"
	| "rate_limit"
	| "transient"
	| "bad_output";

export type Backend =
	/** The Admin only: claude-agent-service's restricted pod, no tools. */
	| { kind: "house"; url: string; token: string }
	| {
			kind: "openai_compatible";
			baseUrl: string;
			apiKey: string;
			model: string;
	  }
	| { kind: "anthropic"; apiKey: string; model: string };

export type BackendKind = Backend["kind"];

export interface LlmRequest {
	purpose: Purpose;
	system: string;
	/** Mail text goes between `<email>` and `</email>` markers. */
	user: string;
	maxTokens: number;
}

/** One back end, bound to one User (or to a key under test). Throws LlmError. */
export interface Llm {
	readonly backend: BackendKind;
	readonly model: string;
	complete(req: LlmRequest): Promise<string>;
	json<T>(req: LlmRequest & { schema: z.ZodType<T> }): Promise<T>;
}

export interface LlmProvider {
	/**
	 * The house back end when `member_checks.admin` is true for `sub`, the
	 * User's own decrypted LLM Key otherwise, null when neither
	 * (`llm.no-key-no-mail`).
	 */
	forUser(sub: string): Promise<Llm | null>;
	/** A back end as given, e.g. the test call before an LLM Key is saved. */
	forBackend(backend: Backend): Llm;
}

// ---------------------------------------------------------------------------
// Mail

export interface MailAddress {
	/** Lower case. */
	address: string;
	/** The display name, or "" when there is none. */
	name: string;
}

/** A message as a reader returns it, parsed and ready for the prefilter. */
export interface RawMessage {
	/**
	 * The `seen_messages.message_key`: the RFC 822 Message-ID without
	 * brackets, else `gmail:<id>` or `imap:<uidvalidity>:<uid>`.
	 */
	key: string;
	/** RFC 822 Message-ID without brackets; null when the message has none. */
	messageId: string | null;
	/** Without brackets. */
	inReplyTo: string | null;
	/** The References ids in order, without brackets. */
	references: string[];
	from: MailAddress;
	to: MailAddress[];
	subject: string;
	date: Date;
	/** The body as plain text; HTML is converted, never stored. */
	text: string;
	/** Headers the prefilter reads (research R12). */
	headers: {
		listUnsubscribe: string | null;
		autoSubmitted: string | null;
		precedence: string | null;
	};
	gmailId: string | null;
	gmailThreadId: string | null;
	imapUid: number | null;
}

/** Where live reading of a mailbox stands (`mailboxes` columns). */
export type MailPosition =
	| {
			kind: "imap";
			uidValidity: number | null;
			lastUid: number | null;
			/** Used when UIDVALIDITY changed: SEARCH SINCE this. */
			lastPolledAt: Date | null;
	  }
	| { kind: "gmail"; historyId: string | null; lastPolledAt: Date | null };

export interface ReadNewResult {
	/** Oldest first. */
	messages: RawMessage[];
	/** The position after these messages; store it with their outcomes. */
	position: MailPosition;
}

export interface HistoryPage {
	/** Newest first. */
	messages: RawMessage[];
	/** Where to resume; null when the scan reached `since`. */
	cursor: HistoryCursor | null;
}

/** The read side of one IMAP mailbox: `INBOX`, plus `\Sent` for appends and reconcile. */
export interface MailReader {
	/**
	 * Logs in and out once; throws MailLoginError when the login is refused.
	 * Gives the `\Sent` path and the end of `INBOX` now, where live polling
	 * starts (older mail is the History Scan's).
	 */
	verify(): Promise<{ sentFolder: string | null; position: MailPosition }>;
	readNew(position: MailPosition): Promise<ReadNewResult>;
	/** One page of the History Scan, newest first, back to `since`. */
	readHistory(
		since: Date,
		cursor: HistoryCursor | null,
		pageSize: number,
	): Promise<HistoryPage>;
	/** Whether `\Sent` holds a message with this Message-ID (draft.reconcile). */
	findSentByMessageId(messageId: string): Promise<boolean>;
	/** Appends a sent message to `\Sent` (non-Gmail hosts). */
	appendSent(raw: Uint8Array): Promise<void>;
}

export type SendResult =
	| { ok: true; providerId: string | null }
	/** The provider refused the message; the Draft becomes `failed`. */
	| { ok: false; error: string };

export interface OutgoingMail {
	/** The complete MIME message. */
	raw: Uint8Array;
	/** Without brackets; also the Message-ID header inside `raw`. */
	messageId: string;
	/** Gmail only: the thread to send in. */
	gmailThreadId?: string;
}

export interface MailSender {
	/** Logs in once; throws MailLoginError when refused. */
	verify(): Promise<void>;
	/** One attempt. A refusal is a result, not a throw. */
	send(mail: OutgoingMail): Promise<SendResult>;
}

/** A login the server refused. An unreachable server is not one: that poll fails and the next tries again. */
export class MailLoginError extends Error {
	readonly protocol: "imap" | "smtp";
	constructor(protocol: "imap" | "smtp", message: string) {
		super(message);
		this.name = "MailLoginError";
		this.protocol = protocol;
	}
}

/** Where to connect, after the host guard (research R2). */
export interface MailLogin {
	/** The host or IP to connect to. */
	host: string;
	port: number;
	/** The TLS name to check, when `host` is an IP or an in-cluster alias. */
	servername: string;
	username: string;
	password: string;
}

export interface ImapLogin extends MailLogin {
	/** The `\Sent` path found at connect; null before that. */
	sentFolder: string | null;
}

// ---------------------------------------------------------------------------
// Google (research R1)

export interface GoogleTokens {
	accessToken: string;
	/** Present on the first consent with access_type=offline. */
	refreshToken: string | null;
	/** Granted scopes, split on spaces. */
	scopes: string[];
	/** From the verified id_token. */
	idToken: { sub: string; email: string } | null;
}

export interface GmailMessageRef {
	id: string;
	threadId: string;
}

export interface GmailMessage extends GmailMessageRef {
	historyId: string;
	/** Milliseconds since the epoch, as a string (the REST field). */
	internalDate: string;
	labelIds: string[];
	/** `format=raw`: the RFC 822 message, base64url. */
	raw: string | null;
	/** `format=metadata`: the headers asked for. */
	headers: { name: string; value: string }[];
}

/** An error answer from Google: `status` is the HTTP status. */
export class GoogleApiError extends Error {
	readonly status: number;
	/** OAuth `error` (e.g. invalid_grant) or the API's reason, when given. */
	readonly code: string | null;
	constructor(status: number, code: string | null, message: string) {
		super(message);
		this.name = "GoogleApiError";
		this.status = status;
		this.code = code;
	}
}

export interface GoogleApi {
	/** POST oauth2.googleapis.com/token, grant_type=authorization_code with PKCE. */
	exchangeCode(input: {
		code: string;
		codeVerifier: string;
		redirectUri: string;
	}): Promise<GoogleTokens>;
	/** POST oauth2.googleapis.com/token, grant_type=refresh_token. */
	refreshAccessToken(refreshToken: string): Promise<string>;
	/** POST oauth2.googleapis.com/revoke. A 400 (already invalid) resolves. */
	revoke(token: string): Promise<void>;
	/** users.getProfile. */
	getProfile(
		accessToken: string,
	): Promise<{ emailAddress: string; historyId: string }>;
	/** users.messages.list; `q` as in Gmail search, e.g. `after:2026/09/01` or `rfc822msgid:<id>`. */
	listMessages(
		accessToken: string,
		query: { q?: string; pageToken?: string; maxResults?: number },
	): Promise<{ messages: GmailMessageRef[]; nextPageToken: string | null }>;
	/** users.history.list, messageAdded only. An expired id throws GoogleApiError 404. */
	listHistory(
		accessToken: string,
		query: { startHistoryId: string; pageToken?: string },
	): Promise<{
		added: GmailMessageRef[];
		historyId: string;
		nextPageToken: string | null;
	}>;
	/** users.messages.get. */
	getMessage(
		accessToken: string,
		id: string,
		format: "raw" | "metadata",
	): Promise<GmailMessage>;
	/** users.messages.send with `{ raw, threadId }`. */
	sendMessage(
		accessToken: string,
		message: { raw: string; threadId?: string },
	): Promise<GmailMessageRef>;
}

// ---------------------------------------------------------------------------
// Plain HTTP, the noreply mailer, the clock

export interface HttpResponse {
	status: number;
	headers: Headers;
	url: string;
	text(): Promise<string>;
	json(): Promise<unknown>;
	bytes(): Promise<Uint8Array>;
}

export interface HttpRequestInit {
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

/** One attempt per call, no retry, no redirect loop surprises; a network failure throws. */
export interface HttpGet {
	get(url: string, init?: HttpRequestInit): Promise<HttpResponse>;
	/** For the few writes: changedetection watch creation. */
	post(
		url: string,
		body: string,
		init?: HttpRequestInit,
	): Promise<HttpResponse>;
	/** changedetection watch update (adminSyncChangedetection). */
	put(url: string, body: string, init?: HttpRequestInit): Promise<HttpResponse>;
}

export interface NoreplyMail {
	to: string;
	subject: string;
	text: string;
	html?: string;
}

/** The Digest's sender: noreply@ through the homelab mail server (research R10). */
export interface NoreplyMailer {
	send(mail: NoreplyMail): Promise<void>;
}

export interface Clock {
	now(): Date;
}
