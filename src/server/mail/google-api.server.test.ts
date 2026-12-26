/**
 * The real GoogleApi against saved Google answers (__fixtures__/google-api.json):
 * every request it makes is recorded and checked, and no request leaves the
 * machine.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GoogleApiError } from "../externals/types";
import { corpusSource } from "../fakes/corpus.server";
import {
	createGoogleApiWith,
	GMAIL_API,
	GOOGLE_REVOKE_URL,
	GOOGLE_TOKEN_URL,
	readIdToken,
} from "./google-api.server";

const saved = JSON.parse(
	readFileSync(join(import.meta.dir, "__fixtures__/google-api.json"), "utf8"),
) as Record<string, Record<string, unknown>>;

function answer(name: string): Record<string, unknown> {
	const value = saved[name];
	if (!value) throw new Error(`no saved answer ${name}`);
	return value;
}

const CLIENT = {
	clientId: "fixture-client.apps.googleusercontent.com",
	clientSecret: "s3cret",
};
const NOW = new Date("2026-12-26T12:00:00Z");

function idToken(claims: Record<string, unknown>): string {
	const part = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.c2ln`;
}

const GOOD_CLAIMS = {
	iss: "https://accounts.google.com",
	aud: CLIENT.clientId,
	sub: "110169484474386276334",
	email: "Candidate@gmail.com",
	email_verified: true,
	exp: NOW.getTime() / 1000 + 3600,
};

interface Recorded {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: string | null;
}

function fakeFetch(
	route: (url: URL, init: RequestInit) => { status: number; body: unknown },
) {
	const calls: Recorded[] = [];
	const fetch = async (url: string, init: RequestInit): Promise<Response> => {
		const headers: Record<string, string> = {};
		new Headers(init.headers).forEach((v, k) => {
			headers[k] = v;
		});
		calls.push({
			url,
			method: init.method ?? "GET",
			headers,
			body: typeof init.body === "string" ? init.body : null,
		});
		const { status, body } = route(new URL(url), init);
		return new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
	};
	return { fetch, calls };
}

describe("GoogleApi over fetch", () => {
	test("mailbox.google-oauth: the code exchange sends the PKCE verifier and reads the scopes and the id_token", async () => {
		const { fetch, calls } = fakeFetch(() => ({
			status: 200,
			body: { ...answer("token"), id_token: idToken(GOOD_CLAIMS) },
		}));
		const google = createGoogleApiWith({
			oauth: CLIENT,
			fetch,
			now: () => NOW,
		});
		const tokens = await google.exchangeCode({
			code: "4/0Ab-code",
			codeVerifier: "verifier-123",
			redirectUri: "https://jobs.viktorbarzin.me/api/mailboxes/google/callback",
		});
		expect(tokens).toEqual({
			accessToken: "ya29.a0-fixture-access",
			refreshToken: "1//0g-fixture-refresh",
			scopes: [
				"openid",
				"https://www.googleapis.com/auth/gmail.send",
				"https://www.googleapis.com/auth/userinfo.email",
				"https://www.googleapis.com/auth/gmail.readonly",
			],
			idToken: { sub: "110169484474386276334", email: "candidate@gmail.com" },
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe(GOOGLE_TOKEN_URL);
		expect(calls[0]?.method).toBe("POST");
		expect(
			Object.fromEntries(new URLSearchParams(calls[0]?.body ?? "")),
		).toEqual({
			code: "4/0Ab-code",
			client_id: CLIENT.clientId,
			client_secret: CLIENT.clientSecret,
			redirect_uri:
				"https://jobs.viktorbarzin.me/api/mailboxes/google/callback",
			grant_type: "authorization_code",
			code_verifier: "verifier-123",
		});
	});

	test("an id_token for another client, from another issuer, or expired gives no identity", () => {
		expect(readIdToken(idToken(GOOD_CLAIMS), CLIENT.clientId, NOW)).toEqual({
			sub: "110169484474386276334",
			email: "candidate@gmail.com",
		});
		for (const claims of [
			{ ...GOOD_CLAIMS, aud: "someone-else" },
			{ ...GOOD_CLAIMS, iss: "https://evil.example" },
			{ ...GOOD_CLAIMS, exp: NOW.getTime() / 1000 - 1 },
		])
			expect(readIdToken(idToken(claims), CLIENT.clientId, NOW)).toBeNull();
		expect(readIdToken("not-a-jwt", CLIENT.clientId, NOW)).toBeNull();
	});

	test("a refused refresh token is GoogleApiError 400 invalid_grant", async () => {
		const { fetch } = fakeFetch(() => ({
			status: 400,
			body: answer("invalidGrant"),
		}));
		const google = createGoogleApiWith({ oauth: CLIENT, fetch });
		const error = await google
			.refreshAccessToken("1//0g-gone")
			.catch((err: unknown) => err);
		expect(error).toBeInstanceOf(GoogleApiError);
		expect(error).toMatchObject({
			status: 400,
			code: "invalid_grant",
			message: "Token has been expired or revoked.",
		});
	});

	test("mailbox.disconnect: revoke posts the token; a 400 (already invalid) still resolves", async () => {
		const ok = fakeFetch(() => ({ status: 200, body: {} }));
		await createGoogleApiWith({ oauth: null, fetch: ok.fetch }).revoke(
			"1//0g-x",
		);
		expect(ok.calls[0]?.url).toBe(GOOGLE_REVOKE_URL);
		expect(ok.calls[0]?.body).toBe("token=1%2F%2F0g-x");
		const gone = fakeFetch(() => ({
			status: 400,
			body: answer("invalidGrant"),
		}));
		await createGoogleApiWith({ oauth: null, fetch: gone.fetch }).revoke(
			"1//0g-x",
		);
		const down = fakeFetch(() => ({ status: 503, body: {} }));
		await expect(
			createGoogleApiWith({ oauth: null, fetch: down.fetch }).revoke("x"),
		).rejects.toBeInstanceOf(GoogleApiError);
	});

	test("history.list asks for messageAdded in INBOX and flattens the added messages once each", async () => {
		const { fetch, calls } = fakeFetch(() => ({
			status: 200,
			body: answer("history"),
		}));
		const google = createGoogleApiWith({ oauth: CLIENT, fetch });
		const result = await google.listHistory("ya29.t", {
			startHistoryId: "987654",
		});
		expect(result).toEqual({
			added: [
				{ id: "18c1a", threadId: "18c1a" },
				{ id: "18c1b", threadId: "18c0f" },
			],
			historyId: "987670",
			nextPageToken: null,
		});
		const url = new URL(calls[0]?.url ?? "");
		expect(`${url.origin}${url.pathname}`).toBe(`${GMAIL_API}/history`);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			startHistoryId: "987654",
			historyTypes: "messageAdded",
			labelId: "INBOX",
		});
		expect(calls[0]?.headers.authorization).toBe("Bearer ya29.t");
	});

	test("an expired historyId is GoogleApiError 404 notFound", async () => {
		const { fetch } = fakeFetch(() => ({
			status: 404,
			body: answer("historyExpired"),
		}));
		const error = await createGoogleApiWith({ oauth: CLIENT, fetch })
			.listHistory("t", { startHistoryId: "1" })
			.catch((err: unknown) => err);
		expect(error).toMatchObject({ status: 404, code: "notFound" });
	});

	test("messages.list passes q and the page token; an empty answer has no messages", async () => {
		const { fetch, calls } = fakeFetch((url) => ({
			status: 200,
			body: url.searchParams.get("pageToken")
				? answer("messagesEmpty")
				: answer("messages"),
		}));
		const google = createGoogleApiWith({ oauth: CLIENT, fetch });
		const first = await google.listMessages("t", {
			q: "in:inbox after:2026/09/26",
			maxResults: 50,
		});
		expect(first).toEqual({
			messages: [
				{ id: "18c1b", threadId: "18c0f" },
				{ id: "18c1a", threadId: "18c1a" },
			],
			nextPageToken: "08123456789",
		});
		const second = await google.listMessages("t", {
			q: "in:inbox after:2026/09/26",
			pageToken: "08123456789",
		});
		expect(second).toEqual({ messages: [], nextPageToken: null });
		expect(new URL(calls[0]?.url ?? "").searchParams.get("q")).toBe(
			"in:inbox after:2026/09/26",
		);
	});

	test("messages.get gives the raw RFC 822 message, and metadata headers when asked", async () => {
		const raw = Buffer.from(corpusSource("agency-band-gbp")).toString(
			"base64url",
		);
		const { fetch, calls } = fakeFetch((url) => ({
			status: 200,
			body:
				url.searchParams.get("format") === "raw"
					? { ...answer("message"), raw }
					: answer("metadata"),
		}));
		const google = createGoogleApiWith({ oauth: CLIENT, fetch });
		const message = await google.getMessage("t", "18c1a", "raw");
		expect(message).toMatchObject({
			id: "18c1a",
			threadId: "18c1a",
			internalDate: "1766999640000",
			raw,
			headers: [],
		});
		const meta = await google.getMessage("t", "18c1a", "metadata");
		expect(meta.raw).toBeNull();
		expect(meta.headers[0]).toEqual({
			name: "From",
			value: "Priya Shah <priya.shah@northbridge-talent.example>",
		});
		expect(
			new URL(calls[1]?.url ?? "").searchParams.getAll("metadataHeaders"),
		).toContain("List-Unsubscribe");
	});

	test("draft.send-in-thread: messages.send posts the raw message with its threadId", async () => {
		const { fetch, calls } = fakeFetch(() => ({
			status: 200,
			body: answer("sent"),
		}));
		const google = createGoogleApiWith({ oauth: CLIENT, fetch });
		expect(
			await google.sendMessage("t", { raw: "UmF3", threadId: "18c1a" }),
		).toEqual({ id: "18c2c", threadId: "18c1a" });
		expect(calls[0]?.url).toBe(`${GMAIL_API}/messages/send`);
		expect(calls[0]?.method).toBe("POST");
		expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
			raw: "UmF3",
			threadId: "18c1a",
		});
	});

	test("users.getProfile gives the starting historyId", async () => {
		const { fetch } = fakeFetch(() => ({
			status: 200,
			body: answer("profile"),
		}));
		expect(
			await createGoogleApiWith({ oauth: CLIENT, fetch }).getProfile("t"),
		).toEqual({ emailAddress: "candidate@gmail.com", historyId: "987654" });
	});

	test("with no OAuth client, token calls refuse without a request", async () => {
		const { fetch, calls } = fakeFetch(() => ({ status: 200, body: {} }));
		await expect(
			createGoogleApiWith({ oauth: null, fetch }).refreshAccessToken("x"),
		).rejects.toMatchObject({ code: "not_configured" });
		expect(calls).toHaveLength(0);
	});
});
