/**
 * The real GoogleApi over fetch (research R1): Google's OAuth token and
 * revoke endpoints and the Gmail REST API. One request per call, no retry,
 * a 30 s timeout (budget rule). Answers are parsed with zod; an error
 * answer becomes GoogleApiError with the HTTP status and Google's reason.
 *
 * The id_token comes straight from Google's token endpoint over TLS, so
 * its signature need not be checked (OpenID Connect Core 3.1.3.7); its
 * issuer, audience and expiry are.
 */
import { z } from "zod";

import {
	type GmailMessage,
	type GoogleApi,
	GoogleApiError,
	type GoogleTokens,
} from "../externals/types";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const TIMEOUT_MS = 30_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const tokenAnswer = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	scope: z.string().default(""),
	id_token: z.string().optional(),
});

const idTokenClaims = z.object({
	iss: z.string(),
	aud: z.union([z.string(), z.array(z.string())]),
	sub: z.string().min(1),
	email: z.string().min(3),
	exp: z.number(),
});

const messageRef = z.object({ id: z.string(), threadId: z.string() });

const listAnswer = z.object({
	messages: z.array(messageRef).optional(),
	nextPageToken: z.string().optional(),
});

const historyAnswer = z.object({
	history: z
		.array(
			z.object({
				messagesAdded: z
					.array(
						z.object({
							message: messageRef.extend({
								labelIds: z.array(z.string()).optional(),
							}),
						}),
					)
					.optional(),
			}),
		)
		.optional(),
	historyId: z.string(),
	nextPageToken: z.string().optional(),
});

const messageAnswer = z.object({
	id: z.string(),
	threadId: z.string(),
	historyId: z.string().default(""),
	internalDate: z.string().default("0"),
	labelIds: z.array(z.string()).default([]),
	raw: z.string().optional(),
	payload: z
		.object({
			headers: z
				.array(z.object({ name: z.string(), value: z.string() }))
				.default([]),
		})
		.optional(),
});

const profileAnswer = z.object({
	emailAddress: z.string(),
	historyId: z.string(),
});

const errorAnswer = z.object({
	error: z.union([
		z.string(),
		z.object({
			code: z.number().optional(),
			message: z.string().optional(),
			status: z.string().optional(),
			errors: z.array(z.object({ reason: z.string().optional() })).optional(),
		}),
	]),
	error_description: z.string().optional(),
});

function base64UrlJson(segment: string): unknown {
	return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

/** `sub` and `email` from an id_token Google's token endpoint gave us, or null when it is not for this client. */
export function readIdToken(
	idToken: string,
	clientId: string,
	now: Date,
): { sub: string; email: string } | null {
	const payload = idToken.split(".")[1];
	if (!payload) return null;
	let claims: z.infer<typeof idTokenClaims>;
	try {
		claims = idTokenClaims.parse(base64UrlJson(payload));
	} catch {
		return null;
	}
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (!ISSUERS.has(claims.iss)) return null;
	if (!audiences.includes(clientId)) return null;
	if (claims.exp * 1000 < now.getTime()) return null;
	return { sub: claims.sub, email: claims.email.toLowerCase() };
}

async function errorOf(response: Response): Promise<GoogleApiError> {
	const text = await response.text();
	let code: string | null = null;
	let message = text.slice(0, 500) || `HTTP ${response.status}`;
	try {
		const parsed = errorAnswer.parse(JSON.parse(text));
		if (typeof parsed.error === "string") {
			code = parsed.error;
			message = parsed.error_description ?? parsed.error;
		} else {
			code = parsed.error.errors?.[0]?.reason ?? parsed.error.status ?? null;
			message = parsed.error.message ?? message;
		}
	} catch {
		// Not JSON: keep the text.
	}
	return new GoogleApiError(response.status, code, message);
}

export interface GoogleApiOptions {
	oauth: { clientId: string; clientSecret: string } | null;
	fetch?: FetchLike;
	now?: () => Date;
}

export function createGoogleApiWith(options: GoogleApiOptions): GoogleApi {
	const doFetch: FetchLike =
		options.fetch ?? ((url, init) => globalThis.fetch(url, init));
	const now = options.now ?? (() => new Date());

	function oauth(): { clientId: string; clientSecret: string } {
		if (!options.oauth)
			throw new GoogleApiError(
				503,
				"not_configured",
				"GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set",
			);
		return options.oauth;
	}

	async function call(url: string, init: RequestInit): Promise<Response> {
		const response = await doFetch(url, {
			...init,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw await errorOf(response);
		return response;
	}

	async function form(url: string, body: Record<string, string>) {
		return call(url, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams(body).toString(),
		});
	}

	async function gmail<T>(
		accessToken: string,
		path: string,
		schema: z.ZodType<T>,
		init: RequestInit = {},
	): Promise<T> {
		const response = await call(`${GMAIL_API}${path}`, {
			...init,
			headers: {
				authorization: `Bearer ${accessToken}`,
				...(init.body ? { "content-type": "application/json" } : {}),
			},
		});
		return schema.parse(await response.json());
	}

	return {
		async exchangeCode({ code, codeVerifier, redirectUri }) {
			const client = oauth();
			const response = await form(GOOGLE_TOKEN_URL, {
				code,
				client_id: client.clientId,
				client_secret: client.clientSecret,
				redirect_uri: redirectUri,
				grant_type: "authorization_code",
				code_verifier: codeVerifier,
			});
			const answer = tokenAnswer.parse(await response.json());
			const tokens: GoogleTokens = {
				accessToken: answer.access_token,
				refreshToken: answer.refresh_token ?? null,
				scopes: answer.scope.split(/\s+/).filter(Boolean),
				idToken: answer.id_token
					? readIdToken(answer.id_token, client.clientId, now())
					: null,
			};
			return tokens;
		},
		async refreshAccessToken(refreshToken) {
			const client = oauth();
			const response = await form(GOOGLE_TOKEN_URL, {
				client_id: client.clientId,
				client_secret: client.clientSecret,
				refresh_token: refreshToken,
				grant_type: "refresh_token",
			});
			return tokenAnswer.parse(await response.json()).access_token;
		},
		async revoke(token) {
			try {
				await form(GOOGLE_REVOKE_URL, { token });
			} catch (err) {
				// 400: the token is already invalid, which is what revoking wants.
				if (err instanceof GoogleApiError && err.status === 400) return;
				throw err;
			}
		},
		getProfile: (accessToken) => gmail(accessToken, "/profile", profileAnswer),
		async listMessages(accessToken, query) {
			const params = new URLSearchParams();
			if (query.q) params.set("q", query.q);
			if (query.pageToken) params.set("pageToken", query.pageToken);
			if (query.maxResults) params.set("maxResults", String(query.maxResults));
			const answer = await gmail(
				accessToken,
				`/messages?${params.toString()}`,
				listAnswer,
			);
			return {
				messages: answer.messages ?? [],
				nextPageToken: answer.nextPageToken ?? null,
			};
		},
		async listHistory(accessToken, query) {
			const params = new URLSearchParams({
				startHistoryId: query.startHistoryId,
				historyTypes: "messageAdded",
				labelId: "INBOX",
			});
			if (query.pageToken) params.set("pageToken", query.pageToken);
			const answer = await gmail(
				accessToken,
				`/history?${params.toString()}`,
				historyAnswer,
			);
			const added = new Map<string, { id: string; threadId: string }>();
			for (const entry of answer.history ?? [])
				for (const { message } of entry.messagesAdded ?? [])
					added.set(message.id, { id: message.id, threadId: message.threadId });
			return {
				added: [...added.values()],
				historyId: answer.historyId,
				nextPageToken: answer.nextPageToken ?? null,
			};
		},
		async getMessage(accessToken, id, format): Promise<GmailMessage> {
			const params = new URLSearchParams({ format });
			if (format === "metadata")
				for (const name of [
					"From",
					"To",
					"Subject",
					"Date",
					"Message-ID",
					"In-Reply-To",
					"References",
					"List-Unsubscribe",
					"Auto-Submitted",
					"Precedence",
				])
					params.append("metadataHeaders", name);
			const answer = await gmail(
				accessToken,
				`/messages/${encodeURIComponent(id)}?${params.toString()}`,
				messageAnswer,
			);
			return {
				id: answer.id,
				threadId: answer.threadId,
				historyId: answer.historyId,
				internalDate: answer.internalDate,
				labelIds: answer.labelIds,
				raw: answer.raw ?? null,
				headers: answer.payload?.headers ?? [],
			};
		},
		sendMessage: (accessToken, message) =>
			gmail(accessToken, "/messages/send", messageRef, {
				method: "POST",
				body: JSON.stringify(message),
			}),
	};
}

/** The Google client externals() hands out outside fake mode; with no OAuth client every call but revoke refuses. */
export function createGoogleApi(
	oauth: { clientId: string; clientSecret: string } | null,
): GoogleApi {
	return createGoogleApiWith({ oauth });
}
