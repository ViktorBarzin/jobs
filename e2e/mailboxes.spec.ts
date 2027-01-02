import { expect, type Page, test } from "@playwright/test";

import {
	call,
	collectErrors,
	onboardUser,
	runJob,
	signedInPage,
} from "./fixtures";

/**
 * Settings, Mailboxes against the built server and worker with the fixture
 * fakes (quickstart Q5 mailbox parts): IMAP connect with both logins
 * checked, the host guard, Gmail connect through the fake Google, the
 * Gmail closed state, disconnect, and no reading for a User with no LLM Key.
 */

interface ImapFields {
	address: string;
	username?: string;
	password: string;
	imapHost?: string;
	smtpHost?: string;
}

async function fillImap(page: Page, fields: ImapFields) {
	await page.getByLabel("Email address").fill(fields.address);
	await page.getByLabel("Username").fill(fields.username ?? fields.address);
	await page.getByLabel("Password or app password").fill(fields.password);
	await page
		.getByLabel("IMAP server")
		.fill(fields.imapHost ?? "imap.mailbox.example");
	await page
		.getByLabel("SMTP server")
		.fill(fields.smtpHost ?? "smtp.mailbox.example");
}

async function mailboxRows(sub: string) {
	return call<{ id: string; status: string; secret: string | null }[]>("/sql", {
		query:
			"select id, status, encode(secret, 'hex') as secret from mailboxes where user_sub = $1",
		params: [sub],
	});
}

test("mailbox.imap-smtp: a wrong SMTP password shows SMTP login failed and saves nothing", async ({
	browser,
}) => {
	const sub = await onboardUser("smtp-wrong@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"smtp-wrong@example.com",
		"/settings/mailboxes",
	);
	const errors = collectErrors(page);
	await fillImap(page, {
		address: "smtp-wrong@mailbox.example",
		password: "wrong-smtp-password",
	});
	await page.getByRole("button", { name: "Check and connect" }).click();
	await expect(page.getByTestId("imap-error")).toContainText(
		"SMTP login failed",
	);
	expect(await mailboxRows(sub)).toEqual([]);
	expect(errors).toEqual([]);
});

test("mailbox.imap-smtp: 10.0.0.5 and localhost are refused before any connection", async ({
	browser,
}) => {
	const sub = await onboardUser("guard@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"guard@example.com",
		"/settings/mailboxes",
	);
	for (const host of ["10.0.0.5", "localhost"]) {
		await fillImap(page, {
			address: "guard@mailbox.example",
			password: "app-password",
			imapHost: host,
		});
		await page.getByRole("button", { name: "Check and connect" }).click();
		await expect(page.getByTestId("imap-error")).toContainText(`${host} is a`);
	}
	expect(await mailboxRows(sub)).toEqual([]);
});

test("history.range-choice, outcome.connect-under-3min, mailbox.poll: a User connects IMAP with the default 3 months, the History Scan runs, and a recruiter mail is filed", async ({
	browser,
}) => {
	const started = Date.now();
	const sub = await onboardUser("imap-ok@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"imap-ok@example.com",
		"/settings/mailboxes",
	);
	const errors = collectErrors(page);
	await expect(page.getByTestId("mailbox-none")).toBeVisible();
	await expect(
		page.getByTestId("imap-form").getByRole("radio", { name: "3 months" }),
	).toBeChecked();
	await fillImap(page, {
		address: "imap-ok@mailbox.example",
		username: "imap-ok-user",
		password: "app-password",
	});
	await page.getByRole("button", { name: "Check and connect" }).click();
	const row = page.getByTestId("mailbox-row");
	await expect(row).toContainText("imap-ok@mailbox.example");
	await expect(row.getByTestId("mailbox-status")).toHaveText("Connected");
	await expect(row.getByTestId("mailbox-history")).toContainText(
		/History Scan of 3 months (queued|running|done)/,
	);
	expect(Date.now() - started).toBeLessThan(3 * 60 * 1000);

	const [box] = await mailboxRows(sub);
	if (!box) throw new Error("no mailbox");
	expect(box.secret).not.toContain(Buffer.from("app-password").toString("hex"));
	const scans = await call<{ n: number }[]>("/sql", {
		query:
			"select count(*)::int as n from pgboss.job where name = 'history.scan' and data->>'mailboxId' = $1",
		params: [box.id],
	});
	expect(scans[0]?.n).toBe(1);
	// The worker finishes the (empty) History Scan; realtime shows it.
	await expect(row.getByTestId("mailbox-history")).toContainText(
		"History Scan of 3 months done.",
		{ timeout: 15_000 },
	);

	await call("/fake/drop-eml", {
		username: "imap-ok-user",
		name: "agency-band-gbp",
		daysAgo: 0,
	});
	const job = await runJob("mailbox.poll", { mailboxId: box.id });
	expect(job.state).toBe("completed");
	const threads = await call<{ recruiter_email: string; state: string }[]>(
		"/sql",
		{
			query:
				"select recruiter_email, state from recruiter_threads where mailbox_id = $1",
			params: [box.id],
		},
	);
	expect(threads).toEqual([
		{
			recruiter_email: "priya.shah@northbridge-talent.example",
			state: "waiting",
		},
	]);
	await expect(row).toContainText("Checked");
	expect(errors).toEqual([]);
});

test("mailbox.google-oauth: start redirects to Google with the four scopes, PKCE and offline consent; the callback connects Gmail and queues the History Scan", async ({
	browser,
}) => {
	const sub = await onboardUser("gmail-ok@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"gmail-ok@example.com",
		"/settings/mailboxes",
	);
	await expect(page.getByTestId("gmail-connect")).toBeVisible();
	await page
		.getByTestId("gmail-connect")
		.getByRole("radio", { name: "1 month" })
		.check();
	await expect(page.getByTestId("gmail-connect-button")).toHaveAttribute(
		"href",
		"/api/mailboxes/google/start?historyMonths=1",
	);
	const start = await page.request.get(
		"/api/mailboxes/google/start?historyMonths=1",
		{ maxRedirects: 0 },
	);
	expect(start.status()).toBe(302);
	const google = new URL(start.headers().location ?? "");
	expect(`${google.origin}${google.pathname}`).toBe(
		"https://accounts.google.com/o/oauth2/v2/auth",
	);
	expect(google.searchParams.get("scope")).toBe(
		"openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
	);
	expect(google.searchParams.get("access_type")).toBe("offline");
	expect(google.searchParams.get("prompt")).toBe("consent");
	expect(google.searchParams.get("code_challenge_method")).toBe("S256");
	expect(google.searchParams.get("code_challenge")).toMatch(
		/^[A-Za-z0-9_-]{43}$/,
	);
	expect(google.searchParams.get("redirect_uri")).toMatch(
		/\/api\/mailboxes\/google\/callback$/,
	);
	const state = google.searchParams.get("state") ?? "";

	// Google sends the browser back with a code.
	await page.goto(
		`/api/mailboxes/google/callback?state=${encodeURIComponent(state)}&code=fixture-gmail-ok&scope=openid`,
	);
	await expect(page).toHaveURL(/\/settings\/mailboxes$/);
	await expect(page.getByTestId("gmail-outcome")).toHaveAttribute(
		"data-outcome",
		"connected",
	);
	const row = page.getByTestId("mailbox-row");
	await expect(row).toContainText("candidate@gmail.example");
	await expect(row).toContainText("Gmail");
	await expect(row.getByTestId("mailbox-history")).toContainText(
		"History Scan of 1 month",
	);
	const [box] = await mailboxRows(sub);
	const scans = await call<{ n: number }[]>("/sql", {
		query:
			"select count(*)::int as n from pgboss.job where name = 'history.scan' and data->>'mailboxId' = $1",
		params: [box?.id],
	});
	expect(scans[0]?.n).toBe(1);

	// A used state does not work twice.
	const again = await page.request.get(
		`/api/mailboxes/google/callback?state=${encodeURIComponent(state)}&code=fixture-gmail-ok`,
		{ maxRedirects: 0 },
	);
	expect(again.status()).toBe(400);
});

test("mailbox.google-oauth: a grant missing gmail.send ends at ?gmail=scopes with a recorded revoke", async ({
	browser,
}) => {
	const sub = await onboardUser("gmail-nosend@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"gmail-nosend@example.com",
		"/settings/mailboxes",
	);
	const start = await page.request.get("/api/mailboxes/google/start", {
		maxRedirects: 0,
	});
	const state =
		new URL(start.headers().location ?? "").searchParams.get("state") ?? "";
	await page.goto(
		`/api/mailboxes/google/callback?state=${encodeURIComponent(state)}&code=fixture-gmail-no-send`,
	);
	await expect(page).toHaveURL(/\/settings\/mailboxes$/);
	await expect(page.getByTestId("gmail-outcome")).toContainText(
		"both Gmail boxes ticked",
	);
	const calls =
		await call<{ type: string; token?: string }[]>("/fake/google-calls");
	expect(
		calls.filter(
			(c) => c.type === "revoke" && c.token === "fixture-refresh-0002",
		).length,
	).toBeGreaterThanOrEqual(1);
	expect(await mailboxRows(sub)).toEqual([]);
});

test("mailbox.gmail-cap: at 100 Google grants the Gmail option closes and points to IMAP", async ({
	browser,
}) => {
	await onboardUser("gmail-cap@example.com", { llm: "own" });
	await call("/sql", {
		query:
			"insert into google_grant_ledger (google_account_hash) select lpad(to_hex(n), 64, 'c') from generate_series(1, 100) n on conflict do nothing",
	});
	try {
		const page = await signedInPage(
			browser,
			"gmail-cap@example.com",
			"/settings/mailboxes",
		);
		const closed = page.getByTestId("gmail-closed");
		await expect(closed).toContainText("100 Users");
		await closed.getByRole("link", { name: "Use IMAP and SMTP" }).click();
		await expect(page).toHaveURL(/#imap$/);
		await expect(page.getByTestId("gmail-connect")).toHaveCount(0);
		const start = await page.request.get("/api/mailboxes/google/start", {
			maxRedirects: 0,
		});
		expect(start.status()).toBe(302);
		expect(start.headers().location).toBe("/settings/mailboxes?gmail=closed");
	} finally {
		await call("/sql", {
			query:
				"delete from google_grant_ledger where google_account_hash like 'cccc%'",
		});
	}
});

test("mailbox.disconnect: Disconnect deletes the password and the mailbox shows as disconnected", async ({
	browser,
}) => {
	const sub = await onboardUser("leaver@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"leaver@example.com",
		"/settings/mailboxes",
	);
	await fillImap(page, {
		address: "leaver@mailbox.example",
		username: "leaver-user",
		password: "app-password",
	});
	await page
		.getByTestId("imap-form")
		.getByRole("radio", { name: "Skip" })
		.check();
	await page.getByRole("button", { name: "Check and connect" }).click();
	const row = page.getByTestId("mailbox-row");
	await expect(row.getByTestId("mailbox-history")).toContainText("skipped");
	await row.getByRole("button", { name: "Disconnect" }).click();
	await expect(row.getByTestId("mailbox-status")).toHaveText("Disconnected");
	const [box] = await mailboxRows(sub);
	expect(box).toMatchObject({ status: "disconnected", secret: null });
});

test("llm.no-key-no-mail: Settings says mail waits for an LLM Key, and mailbox.poll-all queues nothing for that User", async ({
	browser,
}) => {
	const sub = await onboardUser("nokey-mail@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"nokey-mail@example.com",
		"/settings/mailboxes",
	);
	await expect(page.getByText("Jobs reads mail only with one")).toBeVisible();
	await fillImap(page, {
		address: "nokey@mailbox.example",
		username: "nokey-user",
		password: "app-password",
	});
	await page
		.getByTestId("imap-form")
		.getByRole("radio", { name: "Skip" })
		.check();
	await page.getByRole("button", { name: "Check and connect" }).click();
	await expect(page.getByTestId("mailbox-row")).toContainText(
		"nokey@mailbox.example",
	);
	const [box] = await mailboxRows(sub);
	if (!box) throw new Error("no mailbox");
	const job = await runJob("mailbox.poll-all");
	expect(job.state).toBe("completed");
	const polls = await call<{ n: number }[]>("/sql", {
		query:
			"select count(*)::int as n from pgboss.job where name in ('mailbox.poll', 'history.scan') and data->>'mailboxId' = $1",
		params: [box.id],
	});
	expect(polls[0]?.n).toBe(0);
});

test("the Mailboxes screen fits a 390 px phone with no sideways scroll", async ({
	browser,
}) => {
	await onboardUser("phone-mail@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"phone-mail@example.com",
		"/settings/mailboxes",
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByTestId("imap-form")).toBeVisible();
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});
