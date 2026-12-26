/**
 * Gmail connect's start and callback on a real Postgres with the fixture
 * Google (quickstart Q5 Gmail part, contracts/api-routes.md). Zero live
 * calls.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { decryptSecret } from "../crypto.server";
import { googleGrantLedger, mailboxes, oauthStates } from "../db/schema.server";
import { readGoogleCalls } from "../fakes/fixture-google.server";
import { testAdminUrl } from "../fakes/test-database.server";
import {
	beginGoogleConnect,
	type CallbackContext,
	codeChallenge,
	finishGoogleConnect,
	googleAccountHash,
} from "./google-connect.server";
import { createMailWorld, type MailWorld, NOW } from "./testing.server";

const REDIRECT = "https://jobs.viktorbarzin.me/api/mailboxes/google/callback";
const CLIENT_ID = "fixture-client.apps.googleusercontent.com";

let world: MailWorld;
let ctx: CallbackContext;

beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createMailWorld("mail_google");
	ctx = { db: world.db, externals: world.externals, jobs: world.deps.send };
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

async function start(sub: string, historyMonths: 0 | 1 | 3 | 6 | 12 = 3) {
	const url = new URL(
		await beginGoogleConnect(world.db, {
			sub,
			historyMonths,
			clientId: CLIENT_ID,
			redirectUri: REDIRECT,
			now: NOW,
		}),
	);
	return { url, state: url.searchParams.get("state") ?? "" };
}

function finish(
	sub: string,
	state: string,
	code: string | null,
	error: string | null = null,
) {
	return finishGoogleConnect(ctx, sub, { state, code, error }, REDIRECT);
}

describe.skipIf(!testAdminUrl)("Gmail connect", () => {
	test("mailbox.google-oauth: start asks Google for exactly openid, email, gmail.readonly and gmail.send, offline, with consent and an S256 challenge", async () => {
		const { url, state } = await start("starter", 6);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		const params = Object.fromEntries(url.searchParams);
		const [row] = await world.db
			.select()
			.from(oauthStates)
			.where(eq(oauthStates.state, state));
		if (!row) throw new Error("no state row");
		expect(params).toEqual({
			client_id: CLIENT_ID,
			redirect_uri: REDIRECT,
			response_type: "code",
			scope:
				"openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
			access_type: "offline",
			prompt: "consent",
			include_granted_scopes: "false",
			state,
			code_challenge: codeChallenge(row.codeVerifier),
			code_challenge_method: "S256",
		});
		expect(row.userSub).toBe("starter");
		expect(row.historyMonths).toBe(6);
		expect(row.expiresAt.getTime() - NOW.getTime()).toBe(10 * 60 * 1000);
		expect(row.codeVerifier.length).toBeGreaterThanOrEqual(43);
	});

	test("mailbox.google-oauth: the callback exchanges the code once, connects the mailbox with its token encrypted, records the grant and queues the History Scan", async () => {
		const { state } = await start("gmailer");
		const before = world.jobs.length;
		const result = await finish("gmailer", state, "fixture-gmail-ok");
		expect(result).toMatchObject({ kind: "redirect", outcome: "connected" });
		const [row] = await world.db
			.select()
			.from(mailboxes)
			.where(eq(mailboxes.userSub, "gmailer"));
		if (!row?.secret) throw new Error("no mailbox");
		expect(row).toMatchObject({
			kind: "gmail",
			address: "candidate@gmail.example",
			status: "connected",
			historyMonths: 3,
			historyState: "not_started",
			googleAccountHash: googleAccountHash("google-sub-0001"),
		});
		expect(row.gmailHistoryId).not.toBeNull();
		expect(
			Buffer.from(row.secret).includes(Buffer.from("fixture-refresh-0001")),
		).toBe(false);
		expect(
			await decryptSecret(
				{
					table: "mailboxes",
					column: "secret",
					rowId: row.id,
					userSub: "gmailer",
				},
				row.secret,
			),
		).toBe("fixture-refresh-0001");
		expect(
			await world.db
				.select()
				.from(googleGrantLedger)
				.where(
					eq(
						googleGrantLedger.googleAccountHash,
						googleAccountHash("google-sub-0001"),
					),
				),
		).toHaveLength(1);
		expect(world.jobs.slice(before)).toEqual([
			{ name: "history.scan", data: { mailboxId: row.id }, inTx: true },
		]);
		const exchange = readGoogleCalls(world.stateDir).find(
			(c) => c.type === "token" && c.code === "fixture-gmail-ok",
		);
		expect(exchange).toMatchObject({ redirectUri: REDIRECT, ok: true });

		// The state is single use.
		expect(await finish("gmailer", state, "fixture-gmail-ok")).toEqual({
			kind: "bad_state",
		});
	});

	test("mailbox.google-oauth: a grant without gmail.send ends at ?gmail=scopes, is revoked, and connects nothing", async () => {
		const { state } = await start("unticked");
		const result = await finish("unticked", state, "fixture-gmail-no-send");
		expect(result).toEqual({ kind: "redirect", outcome: "scopes" });
		expect(
			readGoogleCalls(world.stateDir).filter(
				(c) => c.type === "revoke" && c.token === "fixture-refresh-0002",
			),
		).toHaveLength(1);
		expect(
			await world.db
				.select()
				.from(mailboxes)
				.where(eq(mailboxes.userSub, "unticked")),
		).toEqual([]);
	});

	test("no refresh token from Google is an error, and the grant is revoked", async () => {
		const { state } = await start("norefresh");
		expect(
			await finish("norefresh", state, "fixture-gmail-no-refresh"),
		).toEqual({
			kind: "redirect",
			outcome: "error",
		});
		expect(
			readGoogleCalls(world.stateDir).some(
				(c) =>
					c.type === "revoke" &&
					c.token === "fixture-access:norefresh@gmail.example",
			),
		).toBe(true);
	});

	test("Google's own refusals: access_denied is `denied`, any other error (the 100-User cap) is `closed`", async () => {
		const a = await start("refused");
		expect(await finish("refused", a.state, null, "access_denied")).toEqual({
			kind: "redirect",
			outcome: "denied",
		});
		const b = await start("refused");
		expect(await finish("refused", b.state, null, "org_internal")).toEqual({
			kind: "redirect",
			outcome: "closed",
		});
	});

	test("a state that is unknown, someone else's, or expired is refused without a token exchange", async () => {
		const tokenCalls = () =>
			readGoogleCalls(world.stateDir).filter((c) => c.type === "token").length;
		const before = tokenCalls();
		expect(await finish("x", "no-such-state", "fixture-gmail-ok")).toEqual({
			kind: "bad_state",
		});
		const mine = await start("victim");
		expect(await finish("attacker", mine.state, "fixture-gmail-ok")).toEqual({
			kind: "bad_state",
		});
		const old = await start("late");
		await world.db
			.update(oauthStates)
			.set({ expiresAt: new Date(NOW.getTime() - 1000) })
			.where(eq(oauthStates.state, old.state));
		expect(await finish("late", old.state, "fixture-gmail-ok")).toEqual({
			kind: "bad_state",
		});
		expect(tokenCalls()).toBe(before);
	});
});
