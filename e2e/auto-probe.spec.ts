/**
 * Fit and Auto Probe through the browser (spec 002 US2, US3) on the fixture
 * clock: a recruiter mail filed on Tuesday 10:12 London is sorted by the
 * worker's real `thread.process` against the fixture LLM with the User's
 * Brief; the Inbox shows its Fit and "Sends at 11:12" with Cancel. Cancel
 * holds it for Approval; left alone, the worker's `draft.auto-probe` sends
 * it in the recruiter's thread. The scheduled job is released by moving its
 * `start_after` to now, since the fixture clock runs ahead of pg-boss's.
 */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

import {
	call,
	collectErrors,
	onboardUser,
	runJob,
	signedInPage,
} from "./fixtures";

/** e2e/stack.ts's APP_ENCRYPTION_KEY. */
const KEY = Buffer.alloc(32, 0x5e);
const MAIL_DIR = resolve(
	import.meta.dirname,
	"../src/server/fakes/__fixtures__/mail",
);
/** Tuesday 29 December 2026, 10:12 in London (GMT). */
const TUE = new Date("2026-12-29T10:12:00Z");
/** A 503 from the provider: not a stop-class error, so the Probe Reply falls back to the template. */
const UNAVAILABLE = {
	class: "transient",
	status: 503,
	message: "Service Unavailable",
};
const BRIEF =
	"Looking for Staff roles. Senior only at £312k total or more.\nFit: AI labs and trading firms. Maybe: any other company.";

function encrypt(plain: string, aad: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", KEY, iv);
	cipher.setAAD(Buffer.from(aad));
	const sealed = Buffer.concat([
		cipher.update(plain, "utf8"),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	const id = createHash("sha256").update(KEY).digest()[0] ?? 0;
	return Buffer.concat([Buffer.from([id]), iv, sealed]).toString("hex");
}

function corpus(name: string) {
	const text = readFileSync(resolve(MAIL_DIR, `${name}.eml`), "utf8").replace(
		/\r\n/g,
		"\n",
	);
	const split = text.indexOf("\n\n");
	const header = (field: string) =>
		new RegExp(`^${field}:\\s*(.+)$`, "im")
			.exec(text.slice(0, split))?.[1]
			?.trim() ?? "";
	const from = /^(.*?)\s*<([^>]+)>$/.exec(header("From"));
	return {
		fromName: from?.[1] ?? "",
		fromAddr: from?.[2] ?? header("From"),
		subject: header("Subject"),
		messageId: header("Message-ID").replace(/^<|>$/g, ""),
		body: text.slice(split + 2).trim(),
	};
}

async function sql<T>(query: string, params: unknown[] = []): Promise<T[]> {
	return call<T[]>("/sql", { query, params });
}

async function setClock(now: Date | null): Promise<void> {
	await call("/fake/clock", { now: now?.toISOString() ?? null });
}

interface Sorted {
	username: string;
	threadId: string;
	draftId: string;
	messageId: string;
}

/**
 * A User with an LLM Key, a Brief and Auto Probe on since yesterday, and a
 * recruiter mail filed at TUE in a new live Recruiter Thread, sorted by the
 * worker's `thread.process`.
 */
async function sortedMail(
	username: string,
	mailName: string,
	options: { probeError?: boolean } = {},
): Promise<Sorted> {
	await setClock(TUE);
	const sub = await onboardUser(username, { llm: "own" });
	if (options.probeError)
		await call("/fake/llm-script", {
			errors: [{ ...UNAVAILABLE, sub, purpose: "probe" }],
		});
	await sql(
		`update profiles set brief = $2, auto_probe_enabled = true,
		 auto_probe_enabled_at = $3, auto_probe_daily_cap = 10, time_zone = 'Europe/London'
		 where user_sub = $1`,
		[sub, BRIEF, new Date(TUE.getTime() - 86_400_000).toISOString()],
	);
	const mail = corpus(mailName);
	const [box] = await sql<{ id: string }>(
		`insert into mailboxes (user_sub, kind, address, status, imap_host, imap_port, smtp_host, smtp_port, username, sent_folder)
		 values ($1, 'imap', 'alex.morgan@candidate.example', 'connected', 'imap.candidate.example', 993, 'smtp.candidate.example', 587, $2, 'Sent')
		 returning id`,
		[sub, `${username}-imap`],
	);
	if (!box) throw new Error("no mailbox");
	await sql(`update mailboxes set secret = decode($1, 'hex') where id = $2`, [
		encrypt("app-password", `mailboxes:secret:${box.id}:${sub}`),
		box.id,
	]);
	const at = new Date(TUE.getTime() - 60_000).toISOString();
	const [thread] = await sql<{ id: string }>(
		`insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email, recruiter_kind, state, origin, last_recruiter_message_at)
		 values ($1, $2, $3, $4, $5, 'agency', 'waiting', 'live', $6) returning id`,
		[sub, box.id, mail.subject, mail.fromName, mail.fromAddr, at],
	);
	if (!thread) throw new Error("no thread");
	const [message] = await sql<{ id: string }>(
		`insert into thread_messages (thread_id, direction, rfc822_message_id, from_addr, from_name, to_addrs, subject, body_text, at)
		 values ($1, 'in', $2, $3, $4, 'Alex Morgan <alex.morgan@candidate.example>', $5, $6, $7) returning id`,
		[
			thread.id,
			mail.messageId,
			mail.fromAddr,
			mail.fromName,
			mail.subject,
			mail.body,
			at,
		],
	);
	if (!message) throw new Error("no message");
	const job = await runJob("thread.process", {
		threadId: thread.id,
		messageId: message.id,
	});
	expect(job.state === "completed" ? null : job.output).toBeNull();
	const [draft] = await sql<{ id: string }>(
		`select id from drafts where thread_id = $1 and state = 'waiting'`,
		[thread.id],
	);
	if (!draft) throw new Error("no Draft");
	return {
		username,
		threadId: thread.id,
		draftId: draft.id,
		messageId: mail.messageId,
	};
}

async function draftRow(draftId: string) {
	const [row] = await sql<{
		state: string;
		auto_send_at: string | null;
		sent_by: string | null;
	}>(`select state, auto_send_at, sent_by from drafts where id = $1`, [
		draftId,
	]);
	return row;
}

/** Lets the worker take the scheduled `draft.auto-probe` job now and waits for it to settle. */
async function releaseAutoProbe(draftId: string): Promise<void> {
	const moved = await sql<{ id: string }>(
		`update pgboss.job set start_after = now()
		 where name = 'draft.auto-probe' and singleton_key = $1 and state = 'created'
		 returning id`,
		[draftId],
	);
	expect(moved).toHaveLength(1);
	await expect
		.poll(
			async () => {
				const [job] = await sql<{ state: string }>(
					`select state from pgboss.job where name = 'draft.auto-probe' and singleton_key = $1`,
					[draftId],
				);
				return job?.state;
			},
			{ timeout: 20_000 },
		)
		.toBe("completed");
}

async function outboxSize(): Promise<number> {
	return (await call<unknown[]>("/fake/smtp-outbox")).length;
}

async function openThread(page: Page, sorted: Sorted) {
	await page.goto(`/inbox/${sorted.threadId}`);
	await expect(page.getByTestId("thread-view")).toBeVisible();
}

test.afterEach(async () => {
	await setClock(null);
});

test("autoprobe.cancel, fit.label, outcome.cancel-holds: a Fit thread sorted Tuesday 10:12 shows 'Sends at 11:12' with Cancel, and Cancel makes it a waiting Draft that never sends", async ({
	browser,
}) => {
	const sorted = await sortedMail("ap-cancel@example.com", "total-only");
	expect((await draftRow(sorted.draftId))?.auto_send_at).not.toBeNull();
	const page = await signedInPage(browser, sorted.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, sorted);

	const row = page.getByTestId("inbox-thread").first();
	await expect(row.getByTestId("thread-row-state")).toContainText(
		"Sends at 11:12",
	);
	await expect(row.getByTestId("fit")).toContainText("Fit");
	const view = page.getByTestId("thread-view");
	await expect(view.getByTestId("fit")).toHaveAttribute("data-fit", "fit");
	await expect(view.getByTestId("fit-reason")).toHaveText(
		"Staff low-latency role at a trading firm in London.",
	);
	const scheduled = page.getByTestId("auto-probe");
	await expect(scheduled).toContainText("Sends at 11:12");
	// Send, Edit and Ignore stay as for any Draft.
	for (const name of ["Send ↗", "Edit", "Ignore"])
		await expect(page.getByRole("button", { name })).toBeVisible();

	await scheduled.getByRole("button", { name: "Cancel" }).click();
	await expect(scheduled).toBeHidden();
	await expect(row.getByTestId("thread-row-state")).toHaveText("Draft waiting");
	expect(await draftRow(sorted.draftId)).toMatchObject({
		state: "waiting",
		auto_send_at: null,
	});

	// Past 11:12 the job runs and finds nothing to send.
	const before = await outboxSize();
	await setClock(new Date("2026-12-29T11:13:00Z"));
	await releaseAutoProbe(sorted.draftId);
	expect(await draftRow(sorted.draftId)).toMatchObject({
		state: "waiting",
		sent_by: null,
	});
	expect(await outboxSize()).toBe(before);
	expect(errors).toEqual([]);
});

test("autoprobe.cancel: Edit on a scheduled Auto Probe cancels it first, so the scheduled send never overtakes the edit", async ({
	browser,
}) => {
	const sorted = await sortedMail("ap-edit@example.com", "total-only");
	const page = await signedInPage(browser, sorted.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, sorted);
	const scheduled = page.getByTestId("auto-probe");
	await expect(scheduled).toContainText("Sends at 11:12");

	await page.getByRole("button", { name: "Edit" }).click();
	await expect(scheduled).toBeHidden();
	await expect(page.getByRole("textbox", { name: "Draft text" })).toBeVisible();
	await expect
		.poll(async () => (await draftRow(sorted.draftId))?.auto_send_at)
		.toBeNull();

	const before = await outboxSize();
	await setClock(new Date("2026-12-29T11:13:00Z"));
	await releaseAutoProbe(sorted.draftId);
	expect(await draftRow(sorted.draftId)).toMatchObject({
		state: "waiting",
		sent_by: null,
	});
	expect(await outboxSize()).toBe(before);
	expect(errors).toEqual([]);
});

test("autoprobe.send-path, autoprobe.send-window: left alone on a 390 px phone, the Auto Probe sends at 11:12 in the recruiter's thread", async ({
	browser,
}) => {
	const sorted = await sortedMail("ap-send@example.com", "agency-no-band");
	const page = await signedInPage(browser, sorted.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await openThread(page, sorted);
	await expect(
		page.getByTestId("thread-view").getByTestId("fit"),
	).toHaveAttribute("data-fit", "maybe");
	await expect(page.getByTestId("auto-probe")).toContainText("Sends at 11:12");
	await expect(
		page.getByTestId("auto-probe").getByRole("button", { name: "Cancel" }),
	).toBeVisible();

	const before = await outboxSize();
	await setClock(new Date("2026-12-29T11:12:30Z"));
	await releaseAutoProbe(sorted.draftId);
	await expect
		.poll(async () => (await draftRow(sorted.draftId))?.state, {
			timeout: 20_000,
		})
		.toBe("sent");
	expect(await draftRow(sorted.draftId)).toMatchObject({
		sent_by: "auto_probe",
	});
	const mails = await call<{ raw: string }[]>("/fake/smtp-outbox");
	expect(mails).toHaveLength(before + 1);
	expect(mails.at(-1)?.raw).toContain(`In-Reply-To: <${sorted.messageId}>`);
	await expect(page.getByTestId("thread-state")).toContainText("Replied");
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	expect(errors).toEqual([]);
});

test("autoprobe.model-text: a Fit thread whose model-written Probe Reply failed gets the filled template, which waits for Approval with no 'Sends at'", async ({
	browser,
}) => {
	const sorted = await sortedMail("ap-template@example.com", "total-only", {
		probeError: true,
	});
	expect(await draftRow(sorted.draftId)).toMatchObject({
		state: "waiting",
		auto_send_at: null,
	});
	const page = await signedInPage(browser, sorted.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, sorted);
	const row = page.getByTestId("inbox-thread").first();
	await expect(row.getByTestId("fit")).toContainText("Fit");
	await expect(row.getByTestId("thread-row-state")).toHaveText("Draft waiting");
	await expect(page.getByTestId("draft-body")).toContainText(
		"Thank you for getting in touch about Staff Systems Engineer at Kestrel Trading",
	);
	await expect(page.getByTestId("auto-probe")).toHaveCount(0);
	for (const name of ["Send ↗", "Edit", "Ignore"])
		await expect(page.getByRole("button", { name })).toBeVisible();
	expect(errors).toEqual([]);
});

test("fit.decline-draft, autoprobe.probe-only: a Not a fit thread shows its Fit and a Decline that waits for Approval", async ({
	browser,
}) => {
	const sorted = await sortedMail(
		"ap-decline@example.com",
		"in-house-band-gbp",
	);
	expect(await draftRow(sorted.draftId)).toMatchObject({
		state: "waiting",
		auto_send_at: null,
	});
	const page = await signedInPage(browser, sorted.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, sorted);
	const row = page.getByTestId("inbox-thread").first();
	await expect(row.getByTestId("fit")).toContainText("Not a fit");
	await expect(row.getByTestId("thread-row-state")).toHaveText(
		"Decline waiting",
	);
	const draft = page.getByTestId("draft");
	await expect(draft).toContainText("Decline");
	await expect(page.getByTestId("draft-body")).toContainText(
		"not a fit for me",
	);
	await expect(page.getByTestId("auto-probe")).toHaveCount(0);
	await expect(
		page.getByTestId("draft-checks").locator("li[data-ok=true]"),
	).toHaveCount(3);
	await expect(page.getByTestId("draft-checks")).toContainText(
		"declines politely, commits to nothing",
	);
	expect(errors).toEqual([]);
});
