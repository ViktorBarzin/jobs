/**
 * The Inbox and Approval through the browser (quickstart Q1, Q2): a
 * recruiter mail filed in a Recruiter Thread is processed by the worker's
 * real `thread.process` against the fixture LLM, the Draft is sent with one
 * tap at 1280 and 390 px, and the fixture SMTP server holds the reply in
 * the recruiter's thread. Draft reply and Decline on a thread with no
 * Draft open go through the worker's real `thread.draft`. The mail is
 * filed by SQL as the mailboxes unit would file it, so this spec depends
 * on no other unit.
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

/** e2e/stack.ts's APP_ENCRYPTION_KEY: the server, the worker and this spec share it. */
const KEY = Buffer.alloc(32, 0x5e);
const MAIL_DIR = resolve(
	import.meta.dirname,
	"../src/server/fakes/__fixtures__/mail",
);
const HOLD_MS = 10_000;

/** crypto.server.ts's format: key id, IV, ciphertext, tag; AAD `table:column:row:sub`. */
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

interface Corpus {
	fromName: string;
	fromAddr: string;
	subject: string;
	messageId: string;
	body: string;
}

function corpus(name: string): Corpus {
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

interface Seeded {
	sub: string;
	username: string;
	threadId: string;
	draftId: string;
	mail: Corpus;
}

/**
 * A User with an LLM Key and an IMAP mailbox, and a recruiter mail filed in
 * a new Recruiter Thread that the worker's `thread.process` turns into a
 * Probe Reply.
 */
async function seedProbe(
	username: string,
	mailName = "agency-no-band",
): Promise<Seeded> {
	const sub = await onboardUser(username, { llm: "own" });
	return seedProbeFor(sub, username, mailName);
}

/** `seedProbe` for a User already onboarded: onboarding again would give a new `sub`. */
async function seedProbeFor(
	sub: string,
	username: string,
	mailName = "agency-no-band",
): Promise<Seeded> {
	const mail = corpus(mailName);
	const [box] = await sql<{ id: string }>(
		`insert into mailboxes (user_sub, kind, address, status, imap_host, imap_port, smtp_host, smtp_port, username, sent_folder)
		 values ($1, 'imap', 'alex.morgan@candidate.example', 'connected', 'imap.candidate.example', 993, 'smtp.candidate.example', 587, $2, 'Sent')
		 on conflict (user_sub, address) do update set status = 'connected'
		 returning id`,
		[sub, `${username}-imap`],
	);
	if (!box) throw new Error("no mailbox");
	await sql(`update mailboxes set secret = decode($1, 'hex') where id = $2`, [
		encrypt("app-password", `mailboxes:secret:${box.id}:${sub}`),
		box.id,
	]);
	const [thread] = await sql<{ id: string }>(
		`insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email, recruiter_kind, state, origin, last_recruiter_message_at)
		 values ($1, $2, $3, $4, $5, 'agency', 'waiting', 'live', now()) returning id`,
		[sub, box.id, mail.subject, mail.fromName, mail.fromAddr],
	);
	if (!thread) throw new Error("no thread");
	const [message] = await sql<{ id: string }>(
		`insert into thread_messages (thread_id, direction, rfc822_message_id, from_addr, from_name, to_addrs, subject, body_text, at)
		 values ($1, 'in', $2, $3, $4, 'Alex Morgan <alex.morgan@candidate.example>', $5, $6, now()) returning id`,
		[
			thread.id,
			mail.messageId,
			mail.fromAddr,
			mail.fromName,
			mail.subject,
			mail.body,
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
	if (!draft) throw new Error("no Probe Reply");
	return { sub, username, threadId: thread.id, draftId: draft.id, mail };
}

interface OutboxMail {
	file: string;
	raw: string;
}

async function outbox(): Promise<OutboxMail[]> {
	return call<OutboxMail[]>("/fake/smtp-outbox");
}

/** The outbox once it holds more than `before` messages. */
async function nextSent(before: number): Promise<OutboxMail> {
	let sent: OutboxMail[] = [];
	await expect
		.poll(
			async () => {
				sent = await outbox();
				return sent.length;
			},
			{ timeout: HOLD_MS + 12_000 },
		)
		.toBeGreaterThan(before);
	const mail = sent[before];
	if (!mail) throw new Error("no mail");
	return mail;
}

function header(raw: string, name: string): string {
	const unfolded = raw.replace(/\r?\n[ \t]+/g, " ");
	return (
		new RegExp(`^${name}:\\s*(.*)$`, "im").exec(unfolded)?.[1]?.trim() ?? ""
	);
}

function body(raw: string): string {
	const text = raw.replace(/\r\n/g, "\n");
	return text
		.slice(text.indexOf("\n\n") + 2)
		.replace(/=\n/g, "")
		.replace(/=([0-9A-F]{2})/g, (_, hex: string) =>
			String.fromCharCode(Number.parseInt(hex, 16)),
		)
		.trim();
}

function expectInThread(raw: string, seeded: Seeded) {
	expect(header(raw, "From")).toBe("alex.morgan@candidate.example");
	expect(header(raw, "In-Reply-To")).toBe(`<${seeded.mail.messageId}>`);
	expect(header(raw, "References")).toMatch(
		new RegExp(`<${seeded.mail.messageId}>$`),
	);
	expect(header(raw, "Subject")).toBe(`Re: ${seeded.mail.subject}`);
}

async function draftState(draftId: string): Promise<string | undefined> {
	const [row] = await sql<{ state: string }>(
		`select state from drafts where id = $1`,
		[draftId],
	);
	return row?.state;
}

async function sendJobs(draftId: string): Promise<{ state: string }[]> {
	return sql<{ state: string }>(
		`select state from pgboss.job where name = 'draft.send' and data->>'draftId' = $1`,
		[draftId],
	);
}

async function openThread(page: Page, seeded: Seeded) {
	await page.goto(`/inbox/${seeded.threadId}`);
	await expect(page.getByTestId("thread-view")).toBeVisible();
	await expect(page.getByTestId("draft-body")).toContainText(
		`Hi ${seeded.mail.fromName.split(" ")[0]},`,
	);
}

test("triage.extract-fields, draft.probe-model-written, draft.probe-asks-open, outcome.probe-within-10min: the Inbox shows the thread's fields and the model's Probe Reply, which asks only what the mail left open", async ({
	browser,
}) => {
	const seeded = await seedProbe("q1-inbox@example.com", "agency-band-gbp");
	const page = await signedInPage(browser, seeded.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByTestId("drafts-waiting")).toHaveText(
		"1 Draft waiting",
	);
	await expect(page.getByTestId("inbox-threads")).toContainText(
		"Helix Payments",
	);
	await expect(page.getByTestId("inbox-thread").first()).toContainText(
		"Draft waiting",
	);
	// On a desk `/` opens the first waiting thread beside the list.
	const view = page.getByTestId("thread-view");
	await expect(view).toContainText("Senior Platform Engineer");
	await expect(view).toContainText("£120k to £140k base");
	await expect(view).toContainText("Hybrid");
	const draft = page.getByTestId("draft-body");
	await expect(draft).toContainText(
		"Thank you for reaching out about the Senior Platform Engineer role at Helix Payments",
	);
	// The mail states the base, the level and the place: only the bonus and
	// equity are open (US1 scenario 13).
	await expect(draft).toContainText("the bonus and equity for the level");
	await expect(draft).not.toContainText("the pay band for the level");
	await expect(
		page.getByTestId("draft-checks").locator("li[data-ok=true]"),
	).toHaveCount(3);
	await expect(page.getByTestId("draft-checks")).toContainText(
		"asks what the mail left open, commits to nothing",
	);
	// research.on-demand, inbox.thread-actions: Company Research is in the
	// action row; Draft reply and Decline wait while the Probe Reply is open.
	const actions = page.getByTestId("thread-actions");
	await expect(actions.getByTestId("research-ask")).toBeVisible();
	await expect(actions.getByTestId("draft-reply")).toHaveCount(0);
	await expect(actions.getByTestId("draft-decline")).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("profile.probe-topics, draft.probe-asks-open: a topic ticked and an own line added in Settings reach the model, and the next Probe Reply asks about them", async ({
	browser,
}) => {
	const username = "topics-probe@example.com";
	const sub = await onboardUser(username, { llm: "own" });
	const settings = await signedInPage(browser, username, "/settings/profile");
	const errors = collectErrors(settings);
	const topics = settings.getByTestId("probe-topics");
	await topics
		.getByRole("checkbox", { name: "Who the role reports to" })
		.check();
	await topics.getByLabel("Own topic 1").fill("whether the team works in Rust");
	await settings.getByRole("button", { name: "Save Profile" }).click();
	await expect(settings.getByTestId("profile-saved")).toBeVisible();

	const seeded = await seedProbeFor(sub, username);
	await openThread(settings, seeded);
	const draft = settings.getByTestId("draft-body");
	await expect(draft).toContainText("who the role reports to");
	await expect(draft).toContainText("whether the team works in Rust");
	// The model was given every topic, the new tick and own line among them
	// (the fixture answers only that list); the mail names the level and the
	// city, so the Probe Reply asks the rest, one bullet each.
	const [row] = await sql<{ body: string; source: string }>(
		`select body_generated as body, source from drafts where id = $1`,
		[seeded.draftId],
	);
	expect(row?.source).toBe("model");
	expect(row?.body.split("\n").filter((l) => l.startsWith("- "))).toEqual([
		"- the pay band for the level, with base, bonus and equity",
		"- the office or remote policy",
		"- who the role reports to",
		"- whether the team works in Rust",
	]);
	expect(errors).toEqual([]);
});

test("draft.send-in-thread, outcome.approve-in-one-tap: one tap on Send at 1280 px sends the reply in the recruiter's thread", async ({
	browser,
}) => {
	const seeded = await seedProbe("send-desk@example.com");
	const page = await signedInPage(browser, seeded.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, seeded);
	const before = (await outbox()).length;
	await page.getByRole("button", { name: "Send ↗" }).click();
	await expect(page.getByTestId("draft-toast")).toContainText("Sent");
	const sent = await nextSent(before);
	expectInThread(sent.raw, seeded);
	expect(body(sent.raw)).toContain(
		"Thank you for reaching out about the Staff Backend Engineer role at Corvid Analytics",
	);
	expect(await draftState(seeded.draftId)).toBe("sent");
	const [thread] = await sql<{ state: string }>(
		`select state from recruiter_threads where id = $1`,
		[seeded.threadId],
	);
	expect(thread?.state).toBe("replied");
	await expect(page.getByTestId("thread-state")).toContainText("Replied");
	expect(await outbox()).toHaveLength(before + 1);
	expect(errors).toEqual([]);
});

test("draft.send-in-thread, outcome.approve-in-one-tap: on a 390 px phone the list opens the thread and Send is in thumb reach above the tab bar", async ({
	browser,
}) => {
	const seeded = await seedProbe("send-phone@example.com");
	const page = await signedInPage(browser, seeded.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	// The phone shows the list alone, then the thread on its own page.
	await expect(page.getByTestId("thread-view")).toBeHidden();
	await page.getByTestId("inbox-thread").first().click();
	await expect(page).toHaveURL(new RegExp(`/inbox/${seeded.threadId}$`));
	await expect(page.getByTestId("inbox-threads")).toBeHidden();
	const send = page.getByRole("button", { name: "Send ↗" });
	const box = await send.boundingBox();
	const nav = await page
		.getByRole("navigation", { name: "Main" })
		.boundingBox();
	if (!box || !nav) throw new Error("no Send or nav");
	expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
	expect(box.y).toBeGreaterThan(844 / 2);
	expect(box.height).toBeGreaterThanOrEqual(44);
	await expect(page.getByTestId("draft-bar")).toContainText(
		"Comp · not stated",
	);
	const before = (await outbox()).length;
	await send.click();
	await expect(page.getByTestId("draft-toast")).toContainText("Sent");
	const sent = await nextSent(before);
	expectInThread(sent.raw, seeded);
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	expect(errors).toEqual([]);
});

test("draft.approve-edit-ignore: Edit then Send sends the edited text, and the checklist re-checks while editing", async ({
	browser,
}) => {
	const seeded = await seedProbe("edit@example.com");
	await sql(
		`update profiles set floor_gbp = 200000, current_pay_gbp = 150000 where user_sub = $1`,
		[seeded.sub],
	);
	const page = await signedInPage(browser, seeded.username);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, seeded);
	await page.getByRole("button", { name: "Edit" }).click();
	const area = page.getByRole("textbox", { name: "Draft text" });
	const send = page.getByRole("button", { name: "Send ↗" });

	// A number near the Floor holds Send.
	await area.fill(
		"Hi Tom,\n\nAnything from £200k works; what is the band?\n\nAlex",
	);
	await expect(page.getByTestId("draft-checks")).toContainText(
		"× Floor not stated: £200k",
	);
	await expect(send).toBeDisabled();

	const edited =
		"Hi Tom,\n\nWhat is the band for this one, and which team is it in?\n\nAlex";
	await area.fill(edited);
	await expect(
		page.getByTestId("draft-checks").locator("li[data-ok=true]"),
	).toHaveCount(3);
	await expect(send).toBeEnabled();
	const before = (await outbox()).length;
	await send.click();
	const sent = await nextSent(before);
	expectInThread(sent.raw, seeded);
	expect(body(sent.raw)).toBe(edited);
	const [row] = await sql<{ body_sent: string }>(
		`select body_sent from drafts where id = $1`,
		[seeded.draftId],
	);
	expect(row?.body_sent).toBe(edited);
});

test("draft.approve-edit-ignore, outcome.zero-unapproved-sends: Ignore sends nothing and the thread leaves the waiting list", async ({
	browser,
}) => {
	const seeded = await seedProbe("ignore@example.com");
	const page = await signedInPage(browser, seeded.username);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, seeded);
	await page.getByRole("button", { name: "Ignore" }).click();
	await expect(page.getByTestId("draft-toast")).toContainText("Ignored");
	await expect(page.getByTestId("drafts-waiting")).toHaveText(
		"0 Drafts waiting",
	);
	await expect(page.getByTestId("inbox-thread").first()).toContainText(
		"Ignored",
	);
	expect(await draftState(seeded.draftId)).toBe("ignored");
	expect(await sendJobs(seeded.draftId)).toEqual([]);
});

test("Undo after Send takes it back before it leaves, and Next Draft opens the next waiting thread", async ({
	browser,
}) => {
	const first = await seedProbe("undo@example.com");
	const page = await signedInPage(browser, first.username);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, first);
	const before = (await outbox()).length;
	await page.getByRole("button", { name: "Send ↗" }).click();
	await page
		.getByTestId("draft-toast")
		.getByRole("button", { name: "Undo" })
		.click();
	await expect(page.getByRole("button", { name: "Send ↗" })).toBeEnabled();
	expect(await draftState(first.draftId)).toBe("waiting");
	// The queued job wakes at the end of the hold and finds nothing to send.
	await expect
		.poll(async () => (await sendJobs(first.draftId)).map((j) => j.state), {
			timeout: HOLD_MS + 10_000,
		})
		.toEqual(["completed"]);
	expect(await outbox()).toHaveLength(before);

	// A second thread for the same User: Next Draft goes there after Ignore.
	const [box] = await sql<{ id: string }>(
		`select id from mailboxes where user_sub = $1`,
		[first.sub],
	);
	const mail = corpus("in-house-no-band");
	const [thread] = await sql<{ id: string }>(
		`insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email, recruiter_kind, state, origin, last_recruiter_message_at)
		 values ($1, $2, $3, $4, $5, 'in_house', 'waiting', 'live', now() - interval '1 hour') returning id`,
		[first.sub, box?.id, mail.subject, mail.fromName, mail.fromAddr],
	);
	const [message] = await sql<{ id: string }>(
		`insert into thread_messages (thread_id, direction, rfc822_message_id, from_addr, from_name, to_addrs, subject, body_text, at)
		 values ($1, 'in', $2, $3, $4, 'Alex Morgan <alex.morgan@candidate.example>', $5, $6, now() - interval '1 hour') returning id`,
		[
			thread?.id,
			mail.messageId,
			mail.fromAddr,
			mail.fromName,
			mail.subject,
			mail.body,
		],
	);
	await runJob("thread.process", {
		threadId: thread?.id,
		messageId: message?.id,
	});
	await expect(page.getByTestId("drafts-waiting")).toHaveText(
		"2 Drafts waiting",
	);
	await page.getByRole("button", { name: "Ignore" }).click();
	await page
		.getByTestId("draft-toast")
		.getByRole("button", { name: "Next Draft" })
		.click();
	await expect(page).toHaveURL(new RegExp(`/inbox/${thread?.id}$`));
	await expect(page.getByTestId("draft-body")).toContainText("Hi Mia,");
});

test("outcome.approve-in-one-tap: a Draft behind the 50 newest threads is in the list, and older threads load on request", async ({
	browser,
}) => {
	const seeded = await seedProbe("q2-deep@example.com", "agency-band-gbp");
	await sql(
		`update recruiter_threads set last_recruiter_message_at = now() - interval '30 days' where id = $1`,
		[seeded.threadId],
	);
	await sql(
		`insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email, recruiter_kind, state, origin, last_recruiter_message_at, extract_status)
		 select user_sub, mailbox_id, 'Newer thread ' || n, 'Sam Lee', 'sam' || n || '@agency.example', 'agency', 'replied', 'live', now() - n * interval '1 minute', 'ok'
		 from recruiter_threads, generate_series(1, 55) as n where id = $1`,
		[seeded.threadId],
	);
	const page = await signedInPage(browser, seeded.username);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByTestId("drafts-waiting")).toHaveText(
		"1 Draft waiting",
	);
	await expect(page.getByTestId("inbox-thread").first()).toContainText(
		"Helix Payments",
	);
	await expect(page.getByTestId("thread-view")).toContainText(
		"Senior Platform Engineer",
	);
	await expect(page.getByTestId("inbox-thread")).toHaveCount(51);
	await page.getByTestId("inbox-more").click();
	await expect(page.getByTestId("inbox-thread")).toHaveCount(56);
	await expect(page.getByTestId("inbox-more")).toHaveCount(0);
});

test("llm.stop-on-auth-error: the Inbox shows the error a User's LLM Key gave", async ({
	browser,
}) => {
	const sub = await onboardUser("keyerror@example.com", { llm: "own" });
	await sql(
		`update llm_keys set last_error_class = 'auth', last_error = 'Incorrect API key provided.', last_error_at = now() where user_sub = $1`,
		[sub],
	);
	const page = await signedInPage(browser, "keyerror@example.com");
	const banner = page.getByTestId("inbox-llm-error");
	await expect(banner).toContainText("Your LLM Key was refused");
	await expect(banner).toContainText("Incorrect API key provided.");
	await banner.getByRole("link", { name: /LLM Key/ }).click();
	await expect(page).toHaveURL(/\/settings\/llm$/);
});

async function openDrafts(
	threadId: string,
): Promise<
	{ kind: string; variant: string | null; auto_send_at: string | null }[]
> {
	return sql(
		`select kind, variant, auto_send_at from drafts where thread_id = $1 and state = 'waiting'`,
		[threadId],
	);
}

/** The Draft sits under the action row and above the recruiter's mail. */
async function expectDraftAboveMail(page: Page) {
	const actions = await page.getByTestId("thread-actions").boundingBox();
	const draft = await page.getByTestId("draft").boundingBox();
	const mail = await page.getByTestId("thread-message").first().boundingBox();
	if (!actions || !draft || !mail) throw new Error("no row, Draft or mail");
	expect(draft.y).toBeGreaterThan(actions.y);
	expect(draft.y + draft.height).toBeLessThan(mail.y);
}

test("inbox.thread-actions, draft.on-request: with no Draft open, Draft reply writes the Probe Reply above the mail and waits for Approval", async ({
	browser,
}) => {
	const seeded = await seedProbe("draft-reply@example.com");
	const page = await signedInPage(browser, seeded.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, seeded);
	await page.getByRole("button", { name: "Ignore" }).click();
	await expect(page.getByTestId("thread-state")).toContainText("Ignored");

	await page.getByTestId("draft-reply").click();
	await expect(page.getByTestId("draft")).toContainText("Probe Reply");
	await expect(page.getByTestId("draft-body")).toContainText(
		"Thank you for reaching out about the Staff Backend Engineer role at Corvid Analytics",
	);
	await expect(page.getByTestId("draft-reply")).toHaveCount(0);
	await expectDraftAboveMail(page);
	expect(await openDrafts(seeded.threadId)).toEqual([
		{ kind: "probe", variant: null, auto_send_at: null },
	]);
	expect(errors).toEqual([]);
});

test("inbox.thread-actions, draft.on-request: Decline on a 390 px phone writes a decline Draft above the mail", async ({
	browser,
}) => {
	const seeded = await seedProbe("draft-decline@example.com");
	const page = await signedInPage(browser, seeded.username);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await openThread(page, seeded);
	await page.getByRole("button", { name: "Ignore" }).click();
	await expect(page.getByTestId("thread-state")).toContainText("Ignored");

	await page.getByTestId("draft-decline").click();
	await expect(page.getByTestId("draft")).toContainText("Decline");
	await expect(page.getByTestId("draft-body")).toContainText(
		"not a fit for me",
	);
	await expect(page.getByTestId("draft-decline")).toHaveCount(0);
	await expectDraftAboveMail(page);
	expect(await openDrafts(seeded.threadId)).toEqual([
		{ kind: "decline", variant: "decline", auto_send_at: null },
	]);
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	expect(errors).toEqual([]);
});

test("inbox.thread-actions, llm.stop-on-auth-error: a key refused while the Draft is written ends the row's wait with the error", async ({
	browser,
}) => {
	const seeded = await seedProbe("draft-refused@example.com");
	const page = await signedInPage(browser, seeded.username);
	await page.setViewportSize({ width: 1280, height: 800 });
	await openThread(page, seeded);
	await page.getByRole("button", { name: "Ignore" }).click();
	await expect(page.getByTestId("thread-state")).toContainText("Ignored");
	await call("/fake/llm-script", {
		errors: [
			{
				class: "auth",
				status: 401,
				message: "Incorrect API key provided.",
				sub: seeded.sub,
				purpose: "follow_up",
			},
		],
	});

	await page.getByTestId("draft-decline").click();
	const actions = page.getByTestId("thread-actions");
	// Well inside the row's 90 s limit: the stored key error ends the wait.
	await expect(actions.getByRole("alert")).toContainText(
		"Incorrect API key provided.",
		{ timeout: 15_000 },
	);
	await expect(actions).not.toContainText("Writing a Draft...");
	await expect(actions.getByTestId("draft-decline")).toBeVisible();
	expect(await openDrafts(seeded.threadId)).toEqual([]);
});

test("access.own-data-only: another User's thread is not found", async ({
	browser,
}) => {
	const seeded = await seedProbe("owner@example.com");
	await onboardUser("other@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"other@example.com",
		`/inbox/${seeded.threadId}`,
	);
	await expect(page.getByTestId("thread-missing")).toBeVisible();
	await expect(page.getByText("Corvid Analytics")).toHaveCount(0);
});
