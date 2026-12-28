import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	onboardUser,
	signedInPage,
} from "./fixtures";

interface ProfileRow {
	level: string | null;
	current_pay_gbp: string | null;
	floor_gbp: string | null;
	target_places: string[];
	stack: string[];
	probe_template: string;
	/** jsonb as text: the app's driver stores some values as JSON strings. */
	probe_topics_text: string;
	digest_enabled: boolean;
	privacy_accepted_at: string | null;
}

async function topicsOf(username: string): Promise<unknown> {
	return JSON.parse((await profileRow(username))?.probe_topics_text ?? "null");
}

async function profileRow(username: string): Promise<ProfileRow | undefined> {
	const [row] = await call<ProfileRow[]>("/sql", {
		query: `select p.*, p.probe_topics #>> '{}' as probe_topics_text from profiles p join member_checks m on m.sub = p.user_sub where m.username = $1`,
		params: [username],
	});
	return row;
}

test("access.open-signup: a new person goes from sign-in to privacy, Profile and Inbox, with no /pending", async ({
	page,
}) => {
	const errors = collectErrors(page);
	const visited: string[] = [];
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
	});
	await addUser("newperson@example.com", [app.usersGroup]);
	await call("/login-as", { username: "newperson@example.com" });
	await page.goto("/api/auth/start?return=%2F");

	// access.privacy-page: shown first, before anything else of the app.
	await expect(page).toHaveURL(/\/privacy$/);
	await expect(
		page.getByRole("heading", { level: 1, name: "Privacy" }),
	).toBeVisible();
	await expect(page.getByText("Comp Points stay in the pool")).toBeVisible();
	await expect(page.getByTestId("ask-access")).toContainText("Jobs Users");
	await page
		.getByRole("button", { name: "I have read this, continue" })
		.click();

	// profile.fields: level, current pay, the Floor, locations and stack.
	await expect(page).toHaveURL(/\/onboarding$/);
	await expect(
		page.getByRole("heading", { name: "Your Profile" }),
	).toBeVisible();
	await page.getByLabel("Level", { exact: true }).selectOption("staff");
	await page.getByLabel("Current pay").fill("182k");
	await expect(page.getByTestId("floor-field")).toContainText("private");
	await page.getByLabel("Floor").fill("215000");
	// profile.location-search: a search field with chips.
	await page.getByLabel("Target locations", { exact: true }).fill("Lond");
	await page.getByRole("option", { name: /^London, United Kingdom/ }).click();
	await expect(page.getByTestId("place-chip")).toHaveText([
		"London, United Kingdom×",
	]);
	await page.getByLabel("Stack").fill("TypeScript, Postgres");
	await page.getByRole("button", { name: "Save and open the Inbox" }).click();

	// Plan step 5 end state: the Inbox, blocked until an LLM Key is added.
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByTestId("inbox-blocked")).toBeVisible();
	expect(visited).not.toContain("/pending");
	// interview.needs-llm: no LLM back end, so no Setup Interview offer.
	expect(visited).not.toContain("/settings/brief");
	await expect(page.getByTestId("interview-offer")).toHaveCount(0);

	const row = await profileRow("newperson@example.com");
	expect(row?.level).toBe("staff");
	expect(Number(row?.current_pay_gbp)).toBe(182_000);
	expect(Number(row?.floor_gbp)).toBe(215_000);
	expect(row?.target_places).toEqual(["city:2643743"]);
	expect(row?.stack).toEqual(["TypeScript", "Postgres"]);
	expect(row?.privacy_accepted_at).not.toBeNull();
	// draft.probe-template: the default template came with the new Profile.
	expect(row?.probe_template).toContain(
		"Thank you for getting in touch about {role_title}",
	);
	// profile.probe-topics: a new User starts with pay band, level and location.
	expect(JSON.parse(row?.probe_topics_text ?? "null")).toEqual({
		ticked: ["pay_band", "level", "location"],
		own: [],
	});

	// Done: onboarding sends a User with a Profile on to the Inbox.
	await page.goto("/onboarding");
	await expect(page).toHaveURL(/\/$/);
	expect(errors).toEqual([]);
});

test("access.privacy-page: a member who accepted already sees the privacy page with a way back", async ({
	browser,
}) => {
	await onboardUser("reread@example.com", { llm: "own" });
	const page = await signedInPage(browser, "reread@example.com", "/privacy");
	await expect(
		page.getByRole("heading", { level: 1, name: "Privacy" }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "I have read this, continue" }),
	).toHaveCount(0);
	await page.getByRole("link", { name: "Back to Jobs" }).click();
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
});

test("profile.floor-private: Settings marks the Floor private and hides it until Show my Floor", async ({
	browser,
}) => {
	const sub = await onboardUser("floor@example.com", { llm: "own" });
	await call("/sql", {
		query: "update profiles set floor_gbp = 215000 where user_sub = $1",
		params: [sub],
	});
	const page = await signedInPage(
		browser,
		"floor@example.com",
		"/settings/profile",
	);
	const errors = collectErrors(page);
	const floor = page.getByTestId("floor-field");
	await expect(floor).toContainText("private");
	await expect(page.getByTestId("floor-hidden")).toBeVisible();
	// No figure, line or hint of the amount before the reveal.
	await expect(page.locator("main")).not.toContainText("215");
	expect(await page.getByLabel("Floor").count()).toBe(0);
	await page.getByRole("button", { name: "Show my Floor" }).click();
	await expect(page.getByLabel("Floor")).toHaveValue("215000");
	await page.getByRole("button", { name: "Hide my Floor" }).click();
	await expect(page.getByTestId("floor-hidden")).toBeVisible();
	expect(errors).toEqual([]);
});

test("digest.opt-out: the Digest switch in Settings turns the Digest off and it stays off", async ({
	browser,
}) => {
	const sub = await onboardUser("digest@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"digest@example.com",
		"/settings/profile",
	);
	const toggle = page.getByRole("switch", { name: "Daily Digest" });
	await expect(toggle).toHaveAttribute("aria-checked", "true");
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "false");
	await expect
		.poll(async () => {
			const [row] = await call<{ digest_enabled: boolean }[]>("/sql", {
				query: "select digest_enabled from profiles where user_sub = $1",
				params: [sub],
			});
			return row?.digest_enabled;
		})
		.toBe(false);
	await page.reload();
	await expect(
		page.getByRole("switch", { name: "Daily Digest" }),
	).toHaveAttribute("aria-checked", "false");
});

test("draft.topics-placeholder: a template without {topics} saves with a warning, not a refusal", async ({
	browser,
}) => {
	await onboardUser("template@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"template@example.com",
		"/settings/profile",
	);
	const template = page.getByLabel("Probe Reply template");
	await expect(template).toHaveValue(/Thank you for getting in touch about/);
	await expect(page.getByTestId("template-warning")).toHaveCount(0);
	await template.fill(
		"Hi {recruiter_first_name},\n\nWhat is the pay band?\n\nKind regards",
	);
	// Re-checked while editing.
	await expect(page.getByTestId("template-warning")).toContainText("{topics}");
	await page.getByRole("button", { name: "Save Profile" }).click();
	await expect(page.getByTestId("profile-saved")).toContainText(
		"does not ask about your Probe Topics",
	);
	const row = await profileRow("template@example.com");
	expect(row?.probe_template).toBe(
		"Hi {recruiter_first_name},\n\nWhat is the pay band?\n\nKind regards",
	);
});

test("interview.entry: onboarding ends with the Setup Interview offer for a User with an LLM Key", async ({
	browser,
}) => {
	await addUser("iv-onboard@example.com", [app.usersGroup]);
	const { sub } = await call<{ sub: string }>("/onboard", {
		username: "iv-onboard@example.com",
		llm: "own",
		level: null,
	});
	const page = await signedInPage(
		browser,
		"iv-onboard@example.com",
		"/onboarding",
	);
	const errors = collectErrors(page);
	await expect(
		page.getByRole("heading", { name: "Your Profile" }),
	).toBeVisible();
	await page.getByLabel("Level", { exact: true }).selectOption("staff");
	await page.getByRole("button", { name: "Save and open the Inbox" }).click();

	await expect(page.getByTestId("interview-offer")).toBeVisible();
	await page.getByRole("button", { name: "Start Setup Interview" }).click();
	await expect(page).toHaveURL(/\/settings\/brief$/);
	await expect(page.getByTestId("interview")).toBeVisible();
	const rows = await call<{ state: string }[]>("/sql", {
		query: "select state from setup_interviews where user_sub = $1",
		params: [sub],
	});
	expect(rows).toHaveLength(1);
	expect(errors).toEqual([]);
});

test("interview.entry: Not now skips the Setup Interview and opens the Inbox", async ({
	browser,
}) => {
	await addUser("iv-skip@example.com", [app.usersGroup]);
	const { sub } = await call<{ sub: string }>("/onboard", {
		username: "iv-skip@example.com",
		llm: "own",
		level: null,
	});
	const page = await signedInPage(
		browser,
		"iv-skip@example.com",
		"/onboarding",
	);
	await page.getByLabel("Level", { exact: true }).selectOption("senior");
	await page.getByRole("button", { name: "Save and open the Inbox" }).click();
	await page.getByRole("button", { name: "Not now" }).click();
	await expect(page).toHaveURL(/\/$/);
	const rows = await call<unknown[]>("/sql", {
		query: "select 1 from setup_interviews where user_sub = $1",
		params: [sub],
	});
	expect(rows).toEqual([]);
});

test("profile.probe-topics: at 390 px Settings lists the 12 Probe Topics, the pay band always ticked; an own line with a number is refused and saves nothing", async ({
	browser,
}) => {
	await onboardUser("topics-settings@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"topics-settings@example.com",
		"/settings/profile",
	);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const topics = page.getByTestId("probe-topics");
	await expect(topics.getByRole("checkbox")).toHaveCount(12);
	const payBand = topics.getByRole("checkbox", {
		name: "The pay band for the level: base, bonus and equity",
	});
	await expect(payBand).toBeChecked();
	await expect(payBand).toBeDisabled();
	await expect(topics).toContainText("Always asked");
	await expect(
		topics.getByRole("checkbox", { name: "The level", exact: true }),
	).toBeChecked();
	const reportsTo = topics.getByRole("checkbox", {
		name: "Who the role reports to",
	});
	await expect(reportsTo).not.toBeChecked();
	// The list wraps at phone width, and each topic is a full tap target.
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(390);
	const row = topics
		.locator("label")
		.filter({ hasText: "Who the role reports to" });
	expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

	await reportsTo.check();
	await topics.getByLabel("Own topic 1").fill("is £5k for conferences usual?");
	await page.getByRole("button", { name: "Save Profile" }).click();
	await expect(page.getByTestId("profile-refused")).toBeVisible();
	await expect(topics.getByRole("alert")).toContainText("Own line 1");
	await expect(page.getByTestId("profile-saved")).toHaveCount(0);
	expect(await topicsOf("topics-settings@example.com")).toEqual({
		ticked: ["pay_band", "level", "location"],
		own: [],
	});

	await topics.getByLabel("Own topic 1").fill("whether the team works in Rust");
	await page.getByRole("button", { name: "Save Profile" }).click();
	await expect(page.getByTestId("profile-saved")).toBeVisible();
	await expect(page.getByTestId("profile-refused")).toHaveCount(0);
	expect(await topicsOf("topics-settings@example.com")).toEqual({
		ticked: ["pay_band", "level", "location", "reports_to"],
		own: ["whether the team works in Rust"],
	});
	expect(errors).toEqual([]);
});
