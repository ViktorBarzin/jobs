/**
 * Gmail as reader and sender over the fixture Google (Q2 Gmail variant,
 * research R1). Zero live calls.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GoogleApiError, MailLoginError } from "../externals/types";
import {
	createFixtureGoogle,
	dropGmailMessage,
	expireGmailHistory,
	readGoogleCalls,
} from "../fakes/fixture-google.server";
import {
	createGmailReader,
	createGmailSender,
	gmailDate,
} from "./gmail.server";

const NOW = new Date("2026-12-26T12:00:00Z");
const EMAIL = "candidate@gmail.example";
const REFRESH = "fixture-refresh-0001";
let stateDir: string;

beforeAll(() => {
	stateDir = mkdtempSync(join(tmpdir(), "jobs-gmail-"));
});
afterAll(() => {
	rmSync(stateDir, { recursive: true, force: true });
});

describe("the Gmail reader and sender", () => {
	test("verify starts live reading at the account's current historyId", async () => {
		const google = createFixtureGoogle(stateDir);
		const reader = createGmailReader(google, REFRESH, () => NOW);
		const { position, sentFolder } = await reader.verify();
		expect(sentFolder).toBeNull();
		expect(position).toMatchObject({ kind: "gmail", lastPolledAt: null });
	});

	test("mailbox.poll: reads what history.list added, then falls back to a date search when the historyId expired", async () => {
		const google = createFixtureGoogle(stateDir);
		const reader = createGmailReader(google, REFRESH, () => NOW);
		const { position } = await reader.verify();
		const dropped = await dropGmailMessage(stateDir, EMAIL, "agency-band-gbp", {
			now: NOW,
			daysAgo: 0,
		});
		const first = await reader.readNew(position);
		expect(
			first.messages.map((m) => [m.gmailId, m.gmailThreadId, m.key]),
		).toEqual([
			[dropped.id, dropped.threadId, "agency-band-gbp@fixtures.jobs.example"],
		]);
		expect(
			first.position.kind === "gmail" && first.position.historyId,
		).not.toBe(position.kind === "gmail" && position.historyId);

		expireGmailHistory(stateDir, EMAIL);
		await dropGmailMessage(stateDir, EMAIL, "in-house-band-gbp", {
			now: NOW,
			daysAgo: 0,
		});
		const second = await reader.readNew({
			...first.position,
			lastPolledAt: new Date(NOW.getTime() - 60_000),
		});
		expect(second.messages.map((m) => m.key)).toContain(
			"in-house-band-gbp@fixtures.jobs.example",
		);
	});

	test("history.scan: pages `in:inbox after:<date>` newest first with Google's page token", async () => {
		const google = createFixtureGoogle(stateDir);
		const reader = createGmailReader(google, REFRESH, () => NOW);
		const since = new Date("2026-12-20T00:00:00Z");
		expect(gmailDate(since)).toBe("2026/12/20");
		const first = await reader.readHistory(since, null, 1);
		expect(first.messages).toHaveLength(1);
		expect(first.cursor).toMatchObject({ kind: "gmail" });
		const second = await reader.readHistory(since, first.cursor, 1);
		expect(second.messages[0]?.key).not.toBe(first.messages[0]?.key);
	});

	test("Q2 Gmail variant, draft.send-in-thread: messages.send carries the threadId and the reply headers", async () => {
		const google = createFixtureGoogle(stateDir);
		const sender = createGmailSender(google, REFRESH);
		const raw = new TextEncoder().encode(
			[
				`From: ${EMAIL}`,
				"To: priya.shah@northbridge-talent.example",
				"Subject: Re: Senior Platform Engineer at Helix Payments, London",
				"Message-ID: <draft-77@jobs.example>",
				"In-Reply-To: <agency-band-gbp@fixtures.jobs.example>",
				"References: <agency-band-gbp@fixtures.jobs.example>",
				"",
				"Hi Priya,",
				"",
			].join("\r\n"),
		);
		const result = await sender.send({
			raw,
			messageId: "draft-77@jobs.example",
			gmailThreadId: "thread-abc",
		});
		expect(result.ok).toBe(true);
		const send = readGoogleCalls(stateDir)
			.filter((c) => c.type === "send")
			.at(-1);
		expect(send).toMatchObject({
			type: "send",
			email: EMAIL,
			threadId: "thread-abc",
		});
		const sentRaw = send?.type === "send" ? send.raw : "";
		expect(sentRaw).toContain(
			"In-Reply-To: <agency-band-gbp@fixtures.jobs.example>",
		);
		expect(sentRaw).toContain(
			"References: <agency-band-gbp@fixtures.jobs.example>",
		);
		expect(sentRaw).toContain(
			"Subject: Re: Senior Platform Engineer at Helix Payments, London",
		);
		const reader = createGmailReader(google, REFRESH, () => NOW);
		expect(await reader.findSentByMessageId("draft-77@jobs.example")).toBe(
			true,
		);
	});

	test("draft.reconcile: a 5xx from messages.send throws a non-refusal, a 4xx is a refusal result", async () => {
		const google = createFixtureGoogle(stateDir);
		const failing = (status: number) =>
			createGmailSender(
				{
					...google,
					async sendMessage() {
						throw new GoogleApiError(status, null, `status ${status}`);
					},
				},
				REFRESH,
			);
		const mail = {
			raw: new TextEncoder().encode("From: a@b.example\r\n\r\nhi"),
			messageId: "x@y",
		};
		const thrown = await failing(503)
			.send(mail)
			.catch((err: unknown) => err);
		expect(thrown).toBeInstanceOf(Error);
		expect(thrown).not.toBeInstanceOf(GoogleApiError);
		expect((thrown as Error).message).toContain("503");
		expect(await failing(400).send(mail)).toEqual({
			ok: false,
			error: "status 400",
		});
	});

	test("a revoked refresh token is a MailLoginError that says to reconnect", async () => {
		const google = createFixtureGoogle(stateDir);
		await google.revoke("fixture-refresh-0002");
		const reader = createGmailReader(google, "fixture-refresh-0002", () => NOW);
		const error = await reader.verify().catch((err: unknown) => err);
		expect(error).toBeInstanceOf(MailLoginError);
		expect((error as MailLoginError).message).toContain("Reconnect Gmail");
		const sender = createGmailSender(google, "fixture-refresh-0002");
		await expect(sender.verify()).rejects.toBeInstanceOf(MailLoginError);
	});
});
