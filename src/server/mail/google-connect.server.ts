/**
 * Gmail connect (contracts/api-routes.md, research R1): the start and
 * callback of Google's consent flow, behind the `/api/mailboxes/google/*`
 * routes. PKCE with S256 and a one-use `oauth_states` row; offline access
 * with forced consent, so Google returns a refresh token; both Gmail
 * scopes required, else the grant is revoked at once. The connect writes
 * the mailbox, the lifetime grant ledger and the History Scan job in one
 * transaction.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";

import { mailboxKeys, meKeys } from "#/lib/query-keys";
import { googleGrantLedger, oauthStates } from "../db/schema.server";
import type { Db } from "../db.server";
import type { Externals } from "../externals/index.server";
import { GoogleApiError, type GoogleTokens } from "../externals/types";
import type { JobSender } from "../jobs/send.server";
import { publishToUser } from "../publish.server";
import { type HistoryMonths, upsertMailbox } from "./mailboxes.server";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_CONNECT_SCOPES = [
	"openid",
	"email",
	GMAIL_READONLY,
	GMAIL_SEND,
] as const;
export const CALLBACK_PATH = "/api/mailboxes/google/callback";
export const SETTINGS_PATH = "/settings/mailboxes";
const STATE_TTL_MS = 10 * 60 * 1000;

/** Where the callback sends the browser: `/settings/mailboxes?gmail=<outcome>`. */
export type GmailOutcome =
	| "connected"
	| "denied"
	| "closed"
	| "scopes"
	| "error";

export function settingsUrl(outcome: GmailOutcome): string {
	return `${SETTINGS_PATH}?gmail=${outcome}`;
}

/** sha256 hex; the ledger and mailboxes keep Google's `sub` only this way. */
export function googleAccountHash(googleSub: string): string {
	return createHash("sha256").update(googleSub).digest("hex");
}

/** The S256 challenge for a PKCE verifier (RFC 7636). */
export function codeChallenge(verifier: string): string {
	return createHash("sha256").update(verifier).digest("base64url");
}

export interface StartInput {
	sub: string;
	historyMonths: HistoryMonths;
	clientId: string;
	redirectUri: string;
	now: Date;
}

/** Writes the state row and gives Google's consent URL. */
export async function beginGoogleConnect(
	db: Db,
	input: StartInput,
): Promise<string> {
	const state = randomBytes(32).toString("base64url");
	const verifier = randomBytes(64).toString("base64url");
	await db.insert(oauthStates).values({
		state,
		userSub: input.sub,
		codeVerifier: verifier,
		historyMonths: input.historyMonths,
		expiresAt: new Date(input.now.getTime() + STATE_TTL_MS),
	});
	const url = new URL(GOOGLE_AUTH_URL);
	url.search = new URLSearchParams({
		client_id: input.clientId,
		redirect_uri: input.redirectUri,
		response_type: "code",
		scope: GMAIL_CONNECT_SCOPES.join(" "),
		access_type: "offline",
		prompt: "consent",
		include_granted_scopes: "false",
		state,
		code_challenge: codeChallenge(verifier),
		code_challenge_method: "S256",
	}).toString();
	return url.toString();
}

export interface CallbackQuery {
	state: string;
	code: string | null;
	error: string | null;
}

export interface CallbackContext {
	db: Db;
	externals: Externals;
	jobs: JobSender;
}

/** `bad_state`: no such state, someone else's, or expired; the route answers a 400 page. */
export type CallbackResult =
	| { kind: "redirect"; outcome: GmailOutcome; mailboxId?: string }
	| { kind: "bad_state" };

async function revokeQuietly(
	externals: Externals,
	tokens: GoogleTokens,
): Promise<void> {
	try {
		await externals.google.revoke(tokens.refreshToken ?? tokens.accessToken);
	} catch {
		// One attempt; the grant is useless to us either way.
	}
}

export async function finishGoogleConnect(
	ctx: CallbackContext,
	sub: string,
	query: CallbackQuery,
	redirectUri: string,
): Promise<CallbackResult> {
	const now = ctx.externals.clock.now();
	const [row] = await ctx.db
		.delete(oauthStates)
		.where(
			and(eq(oauthStates.state, query.state), eq(oauthStates.userSub, sub)),
		)
		.returning();
	if (!row || row.expiresAt.getTime() < now.getTime())
		return { kind: "bad_state" };
	if (query.error)
		return {
			kind: "redirect",
			outcome: query.error === "access_denied" ? "denied" : "closed",
		};
	if (!query.code) return { kind: "redirect", outcome: "error" };

	let tokens: GoogleTokens;
	try {
		tokens = await ctx.externals.google.exchangeCode({
			code: query.code,
			codeVerifier: row.codeVerifier,
			redirectUri,
		});
	} catch (err) {
		if (err instanceof GoogleApiError)
			return { kind: "redirect", outcome: "error" };
		throw err;
	}
	if (
		!tokens.scopes.includes(GMAIL_READONLY) ||
		!tokens.scopes.includes(GMAIL_SEND)
	) {
		await revokeQuietly(ctx.externals, tokens);
		return { kind: "redirect", outcome: "scopes" };
	}
	const refreshToken = tokens.refreshToken;
	const identity = tokens.idToken;
	if (!refreshToken || !identity) {
		await revokeQuietly(ctx.externals, tokens);
		return { kind: "redirect", outcome: "error" };
	}
	let historyId: string;
	try {
		historyId = (await ctx.externals.google.getProfile(tokens.accessToken))
			.historyId;
	} catch (err) {
		if (!(err instanceof GoogleApiError)) throw err;
		await revokeQuietly(ctx.externals, tokens);
		return { kind: "redirect", outcome: "error" };
	}
	const hash = googleAccountHash(identity.sub);
	const months = row.historyMonths;
	const mailboxId = await ctx.db.transaction(async (tx) => {
		const id = await upsertMailbox(
			tx,
			sub,
			identity.email.toLowerCase(),
			refreshToken,
			{
				kind: "gmail",
				status: "connected",
				statusDetail: null,
				imapHost: null,
				imapPort: null,
				smtpHost: null,
				smtpPort: null,
				username: null,
				googleAccountHash: hash,
				gmailHistoryId: historyId,
				imapUidvalidity: null,
				imapLastUid: null,
				sentFolder: null,
				lastPolledAt: null,
				disconnectNotedAt: null,
				historyMonths: months,
				historyState: months === 0 ? "skipped" : "not_started",
				historyCursor: null,
			},
		);
		await tx
			.insert(googleGrantLedger)
			.values({ googleAccountHash: hash })
			.onConflictDoNothing();
		if (months > 0)
			await ctx.jobs.send("history.scan", { mailboxId: id }, { tx });
		await publishToUser(tx, sub, [mailboxKeys.all, meKeys.all]);
		return id;
	});
	return { kind: "redirect", outcome: "connected", mailboxId };
}
