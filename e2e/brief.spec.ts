import { expect, test } from "@playwright/test";

import { call, collectErrors, onboardUser, signedInPage } from "./fixtures";

interface BriefRow {
	brief: string | null;
	auto_probe_enabled: boolean;
	auto_probe_enabled_at: string | null;
	auto_probe_daily_cap: number;
	time_zone: string;
}

async function briefRow(sub: string): Promise<BriefRow | undefined> {
	const [row] = await call<BriefRow[]>("/sql", {
		query:
			"select brief, auto_probe_enabled, auto_probe_enabled_at, auto_probe_daily_cap, time_zone from profiles where user_sub = $1",
		params: [sub],
	});
	return row;
}

test("brief.edit: a saved Brief shows after a reload, editable, with its count", async ({
	browser,
}) => {
	const sub = await onboardUser("brief-writer@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"brief-writer@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	const field = page.getByLabel("Brief", { exact: true });
	await expect(field).toHaveValue("");
	const text = "Staff platform roles.\nFit: AI labs.";
	await field.fill(text);
	await expect(page.getByTestId("brief-count")).toHaveText(
		`${text.length} / 2,000`,
	);
	await page.getByRole("button", { name: "Save Brief" }).click();
	await expect(page.getByTestId("brief-saved")).toBeVisible();

	await page.reload();
	await expect(page.getByLabel("Brief", { exact: true })).toHaveValue(
		"Staff platform roles.\nFit: AI labs.",
	);
	await page
		.getByLabel("Brief", { exact: true })
		.fill("Staff or Principal platform roles.");
	await page.getByRole("button", { name: "Save Brief" }).click();
	await expect(page.getByTestId("brief-saved")).toBeVisible();
	expect((await briefRow(sub))?.brief).toBe(
		"Staff or Principal platform roles.",
	);
	// Over 2,000 characters cannot be saved.
	await page.getByLabel("Brief", { exact: true }).fill("x".repeat(2_001));
	await expect(page.getByRole("button", { name: "Save Brief" })).toBeDisabled();
	expect(errors).toEqual([]);
});

test("autoprobe.default-off, autoprobe.model-text: the Auto Probe switch says it sends model-written Probe Replies, and is off and disabled until a Brief exists", async ({
	browser,
}) => {
	const sub = await onboardUser("brief-switch@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"brief-switch@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	const toggle = page.getByRole("switch", { name: "Auto Probe" });
	await expect(toggle).toHaveAttribute("aria-checked", "false");
	await expect(toggle).toBeDisabled();
	await expect(page.getByTestId("auto-probe")).toContainText("Needs a Brief.");
	await expect(toggle).toHaveAccessibleDescription(
		/^Sends model-written Probe Replies\./,
	);

	await page.getByLabel("Brief", { exact: true }).fill("Staff roles only.");
	await page.getByRole("button", { name: "Save Brief" }).click();
	await expect(toggle).toBeEnabled();
	await expect(toggle).toHaveAccessibleDescription(
		"Sends model-written Probe Replies to Fit and Maybe threads after 1 hour. One that falls back to your template waits for you. Cancel from the Inbox.",
	);
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "true");
	await expect
		.poll(async () => (await briefRow(sub))?.auto_probe_enabled)
		.toBe(true);
	expect((await briefRow(sub))?.auto_probe_enabled_at).not.toBeNull();
	await page.reload();
	await expect(
		page.getByRole("switch", { name: "Auto Probe" }),
	).toHaveAttribute("aria-checked", "true");
	expect(errors).toEqual([]);
});

test("autoprobe.switch-off: clearing the Brief switches Auto Probe off and every scheduled Draft waits for Approval", async ({
	browser,
}) => {
	const sub = await onboardUser("brief-clear@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"brief-clear@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await page.getByLabel("Brief", { exact: true }).fill("Staff roles only.");
	await page.getByRole("button", { name: "Save Brief" }).click();
	const toggle = page.getByRole("switch", { name: "Auto Probe" });
	await expect(toggle).toBeEnabled();
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "true");

	const { draftId } = await call<{ draftId: string }>("/seed-thread", {
		username: "brief-clear@example.com",
		notify: false,
	});
	await call("/sql", {
		query:
			"update drafts set auto_send_at = now() + interval '1 hour' where id = $1",
		params: [draftId],
	});

	await page.getByLabel("Brief", { exact: true }).fill("");
	await expect(page.getByTestId("brief-clear-warning")).toBeVisible();
	await page.getByRole("button", { name: "Save Brief" }).click();
	await expect(toggle).toHaveAttribute("aria-checked", "false");
	await expect(toggle).toBeDisabled();
	const row = await briefRow(sub);
	expect([row?.brief, row?.auto_probe_enabled]).toEqual([null, false]);
	const [draft] = await call<{ state: string; auto_send_at: string | null }[]>(
		"/sql",
		{
			query: "select state, auto_send_at from drafts where id = $1",
			params: [draftId],
		},
	);
	expect(draft).toEqual({ state: "waiting", auto_send_at: null });
	expect(errors).toEqual([]);
});

test("autoprobe.daily-cap: the User sets the cap from 1 to 50 and sees today's count", async ({
	browser,
}) => {
	const sub = await onboardUser("brief-cap@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"brief-cap@example.com",
		"/settings/brief",
	);
	const cap = page.getByLabel("Daily cap");
	await expect(cap).toHaveValue("10");
	await expect(page.getByTestId("auto-probe-today")).toHaveText("0 of 10");
	await cap.fill("51");
	await expect(page.getByRole("button", { name: "Save cap" })).toBeDisabled();
	await cap.fill("3");
	await page.getByRole("button", { name: "Save cap" }).click();
	await expect(page.getByTestId("auto-probe-today")).toHaveText("0 of 3");
	expect((await briefRow(sub))?.auto_probe_daily_cap).toBe(3);
	await page.reload();
	await expect(page.getByLabel("Daily cap")).toHaveValue("3");
});

test("autoprobe.time-zone: the Profile holds a time zone, Europe/London by default", async ({
	browser,
}) => {
	const sub = await onboardUser("brief-tz@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"brief-tz@example.com",
		"/settings/profile",
	);
	const errors = collectErrors(page);
	const zone = page.getByLabel("Time zone");
	await expect(zone).toHaveValue("Europe/London");
	await zone.fill("Mars/Olympus");
	await page.getByRole("button", { name: "Save Profile" }).click();
	await expect(page.getByRole("alert")).toContainText("is not a time zone");
	await zone.fill("America/New_York");
	await page.getByRole("button", { name: "Save Profile" }).click();
	await expect(page.getByTestId("profile-saved")).toBeVisible();
	expect((await briefRow(sub))?.time_zone).toBe("America/New_York");
	await page.getByRole("link", { name: "Brief", exact: true }).click();
	await expect(page.getByTestId("auto-probe-tz")).toHaveText(
		"America/New_York",
	);
	expect(errors).toEqual([]);
});
