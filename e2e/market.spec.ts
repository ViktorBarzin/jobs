import { expect, type Page, test } from "@playwright/test";

import {
	call,
	collectErrors,
	navLink,
	onboardUser,
	signedInPage,
} from "./fixtures";

/**
 * The Market screen (US3, Quickstart Q9) on the built app: shown and hidden
 * Market Buckets, the recruiter band compare, and the Floor kept off the
 * page until "Show my Floor". Seeded straight into the database.
 */
const USER = "market-viewer@example.com";
const OTHER = "market-other@example.com";

async function sql(query: string, params: unknown[] = []) {
	return call<Record<string, unknown>[]>("/sql", { query, params });
}

/** One Comp Point; `origin` decides the Job Source row. */
async function point(
	slug: string,
	key: string,
	origin: "job_source" | "recruiter_mail",
	level: string,
	base: number,
	bonus: number,
	equity: number,
) {
	await sql(
		`insert into comp_points (origin, job_source_id, external_key, dedupe_key, company_id, level,
		   location_bucket, currency, base_min, base_max, bonus_min, bonus_max, equity_min, equity_max,
		   observed_on, last_seen_on, seen_by_users)
		 select $1, js.id, $2, $3, c.id, $4, 'london', 'GBP', $5, $5, $6, $6, $7, $7,
		        current_date - 10, current_date - 10, $8
		 from job_sources js, companies c
		 where js.slug = $9 and c.slug = $10
		 on conflict do nothing`,
		[
			origin,
			origin === "job_source" ? key : null,
			origin === "recruiter_mail" ? key.padEnd(64, "0") : null,
			level,
			base,
			bonus,
			equity,
			origin === "recruiter_mail" ? 1 : 0,
			origin === "job_source" ? "levels_fyi" : "recruiter_mail",
			slug,
		],
	);
}

async function userCount(slug: string, level: string, n: number) {
	await sql(
		`insert into market_buckets (company_id, level, location_bucket, user_count)
		 select id, $2, 'london', $3 from companies where slug = $1
		 on conflict (company_id, level, location_bucket) do update set user_count = excluded.user_count`,
		[slug, level, n],
	);
}

test.beforeAll(async () => {
	await sql(
		`insert into companies (slug, display_name) values
		   ('halden-trading', 'Halden Trading'), ('quayside-ai', 'Quayside AI'),
		   ('marrow-labs', 'Marrow Labs'), ('solent-pay', 'Solent Pay')
		 on conflict (slug) do nothing`,
	);
	// Shown: 3 levels.fyi points.
	await point(
		"halden-trading",
		"e2e-h1",
		"job_source",
		"staff",
		190_000,
		40_000,
		50_000,
	);
	await point(
		"halden-trading",
		"e2e-h2",
		"job_source",
		"staff",
		200_000,
		45_000,
		60_000,
	);
	await point(
		"halden-trading",
		"e2e-h3",
		"job_source",
		"staff",
		210_000,
		50_000,
		95_000,
	);
	// Shown: 3 recruiter-mail points from 2 Users.
	await point(
		"quayside-ai",
		"e2e-q1",
		"recruiter_mail",
		"senior",
		120_000,
		10_000,
		15_000,
	);
	await point(
		"quayside-ai",
		"e2e-q2",
		"recruiter_mail",
		"senior",
		130_000,
		12_000,
		20_000,
	);
	await point(
		"quayside-ai",
		"e2e-q3",
		"recruiter_mail",
		"senior",
		140_000,
		14_000,
		25_000,
	);
	await userCount("quayside-ai", "senior", 2);
	// Hidden and named: 1 levels.fyi point.
	await point("marrow-labs", "e2e-m1", "job_source", "senior", 150_000, 0, 0);
	// Hidden and never named: 3 recruiter-mail points from 1 User.
	await point(
		"solent-pay",
		"e2e-s1",
		"recruiter_mail",
		"senior",
		100_000,
		0,
		0,
	);
	await point(
		"solent-pay",
		"e2e-s2",
		"recruiter_mail",
		"senior",
		105_000,
		0,
		0,
	);
	await point(
		"solent-pay",
		"e2e-s3",
		"recruiter_mail",
		"senior",
		110_000,
		0,
		0,
	);
	await userCount("solent-pay", "senior", 1);

	const sub = await onboardUser(USER, { llm: "none" });
	await sql("update profiles set floor_gbp = 215000 where user_sub = $1", [
		sub,
	]);
	await onboardUser(OTHER, { llm: "own" });
	await call("/seed-thread", {
		username: OTHER,
		notify: false,
		company: "Solent Pay",
		role: "Senior Payments Engineer",
	});
});

function bucket(page: Page, company: string) {
	return page.getByTestId("market-bucket").filter({ hasText: company });
}

async function openMarket(page: Page) {
	await navLink(page, "Market").click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Market" }),
	).toBeVisible();
	await expect(page.getByTestId("market-buckets")).toBeVisible();
}

test("market.pooled-buckets: buckets show median and range in GBP; hidden ones say why (market.k-threshold)", async ({
	browser,
}) => {
	const page = await signedInPage(browser, USER);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 900 });
	await openMarket(page);

	const halden = bucket(page, "Halden Trading");
	await expect(halden).toContainText("Staff · London");
	await expect(halden).toContainText("3 Comp Points");
	await expect(halden.getByTestId("bucket-base")).toContainText("£200k");
	await expect(halden.getByTestId("bucket-base")).toContainText(
		"£190k to £210k",
	);
	await expect(halden.getByTestId("bucket-total")).toContainText("£305k");
	await expect(bucket(page, "Quayside AI")).toContainText("3 Comp Points");

	const hidden = page.getByTestId("market-hidden");
	await expect(hidden).toContainText("Marrow Labs · Senior · London");
	await expect(hidden).toContainText("hidden · fewer than 3 Comp Points");
	await expect(hidden).toContainText("hidden · Comp Points from only 1 User");
	expect(errors).toEqual([]);
});

test("access.own-data-only: Market shows no other User's thread, recruiter or single-User bucket", async ({
	browser,
}) => {
	const page = await signedInPage(browser, USER);
	await openMarket(page);
	const body = (await page.locator("main").textContent()) ?? "";
	expect(body).not.toContain("Solent Pay");
	expect(body).not.toContain("Priya Shah");
	expect(body).not.toContain("Senior Payments Engineer");
});

test("profile.floor-private: the Floor is off the page until Show my Floor, then marked private", async ({
	browser,
}) => {
	const page = await signedInPage(browser, USER);
	const errors = collectErrors(page);
	await openMarket(page);
	const compare = page.getByTestId("market-compare");
	await expect(compare).toContainText("Floor · private");
	await expect(page.getByTestId("floor-marker")).toHaveCount(0);
	const before = (await page.locator("main").innerHTML()) ?? "";
	expect(before).not.toContain("£215k");
	expect(before).not.toContain("Private Floor");

	await compare.getByRole("button", { name: "Show my Floor" }).click();
	await expect(page.getByTestId("floor-value")).toHaveText(
		"Private Floor · £215k",
	);
	await expect(page.getByTestId("floor-marker")).toBeVisible();

	await compare.getByRole("button", { name: "Hide my Floor" }).click();
	await expect(page.getByTestId("floor-marker")).toHaveCount(0);
	expect((await page.locator("main").innerHTML()) ?? "").not.toContain("£215k");
	expect(errors).toEqual([]);
});

test("compare a recruiter's band against a Market Bucket, from a link and by typing", async ({
	browser,
}) => {
	const page = await signedInPage(
		browser,
		USER,
		"/market?company=Halden%20Trading&level=staff&location=london&min=260000&max=320000",
	);
	const compare = page.getByTestId("market-compare");
	await expect(page.getByTestId("compare-title")).toHaveText(
		"Halden Trading · Staff · London",
	);
	await expect(page.getByTestId("compare-band")).toHaveText(
		"Recruiter band · £260k to £320k",
	);
	await expect(page.getByTestId("compare-median")).toHaveText(
		"Median total · £305k",
	);
	await expect(page.getByTestId("band-span")).toBeVisible();

	await compare
		.getByLabel("Market Bucket")
		.selectOption({ label: "Quayside AI · Senior · London" });
	await compare.getByLabel("Compare").selectOption("base");
	await compare.getByLabel("Recruiter band from (£k)").fill("125");
	await compare.getByLabel("to (£k)").fill("135");
	await expect(page.getByTestId("compare-band")).toHaveText(
		"Recruiter band · £125k to £135k",
	);
	await expect(page.getByTestId("compare-median")).toHaveText(
		"Median base · £130k",
	);
});

test("on a phone each Market Bucket is one card, with no sideways scroll", async ({
	browser,
}) => {
	const page = await signedInPage(browser, USER);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await openMarket(page);
	const cards = page.getByTestId("market-bucket");
	expect(await cards.count()).toBeGreaterThanOrEqual(2);
	const first = await cards.nth(0).boundingBox();
	const second = await cards.nth(1).boundingBox();
	if (!first || !second) throw new Error("no cards");
	expect(first.width).toBeGreaterThan(330);
	expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
	await expect(
		bucket(page, "Halden Trading").getByText("Total", { exact: true }),
	).toBeVisible();
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	expect(errors).toEqual([]);
});
