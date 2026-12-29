import { expect, test } from "@playwright/test";

import {
	call,
	collectErrors,
	navLink,
	onboardUser,
	signedInPage,
} from "./fixtures";

/** Rows that still carry `sub`: every public table with a user_sub column, plus the identity tables. */
async function rowsWithSub(sub: string): Promise<Record<string, number>> {
	const tables = await call<{ table_name: string }[]>("/sql", {
		query: `select table_name from information_schema.columns
			where table_schema = 'public' and column_name = 'user_sub' order by table_name`,
	});
	const counts: Record<string, number> = {};
	const checks: [string, string][] = [
		...tables.map((t): [string, string] => [t.table_name, "user_sub"]),
		["member_checks", "sub"],
		["access_requests", "sub"],
		["auth_account", "account_id"],
		["companies", "added_by_sub"],
	];
	for (const [table, column] of checks) {
		const [row] = await call<{ n: number }[]>("/sql", {
			query: `select count(*)::int as n from "${table}" where "${column}" = $1`,
			params: [sub],
		});
		counts[table] = row?.n ?? 0;
	}
	return counts;
}

test("account.delete: the typed confirmation deletes every row of the User and lands on /goodbye signed out", async ({
	browser,
}) => {
	const sub = await onboardUser("leaver@example.com", { llm: "own" });
	const other = await onboardUser("stayer@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"leaver@example.com",
		"/settings/account",
	);
	const errors = collectErrors(page);
	await call("/seed-thread", { username: "leaver@example.com", notify: false });
	await call("/sql", {
		query: `with company as (
				insert into companies (slug, display_name, added_by_sub) values ('e2e-helix', 'E2E Helix', $1)
				returning id),
			points as (
				insert into comp_points (origin, job_source_id, dedupe_key, company_id, level, location_bucket,
					currency, total_min, total_max, observed_on, last_seen_on, seen_by_users)
				select 'job_source', js.id, repeat(v.k, 64), company.id, 'senior', 'london', 'GBP', 1e5, 1.2e5,
					current_date, current_date, v.seen
				from job_sources js, company, (values ('e', 1), ('f', 2)) as v(k, seen)
				where js.slug = 'recruiter_mail'
				returning id, seen_by_users),
			mine as (insert into comp_point_sightings (comp_point_id, user_sub) select id, $1 from points),
			theirs as (
				insert into comp_point_sightings (comp_point_id, user_sub)
				select id, $2 from points where seen_by_users = 2)
			insert into market_buckets (company_id, level, location_bucket, user_count)
			select id, 'senior', 'london', 2 from company`,
		params: [sub, other],
	});
	const before = await rowsWithSub(sub);
	expect(before.recruiter_threads).toBe(1);
	expect(before.auth_account).toBe(1);

	await expect(
		page.getByRole("heading", { level: 2, name: "Delete my account" }),
	).toBeVisible();
	const submit = page.getByTestId("account-delete-submit");
	await expect(submit).toBeDisabled();
	await page.getByTestId("account-delete-confirm").fill("delete my");
	await expect(submit).toBeDisabled();
	await page.getByTestId("account-delete-confirm").fill("delete my account");
	await expect(submit).toBeEnabled();
	await submit.click();

	await expect(page).toHaveURL(/\/goodbye$/);
	await expect(
		page.getByRole("heading", { level: 1, name: "Your account is deleted" }),
	).toBeVisible();
	for (const [table, n] of Object.entries(await rowsWithSub(sub)))
		expect({ table, n }).toEqual({ table, n: 0 });

	// account.delete-keeps-comp-points: the points and the bucket count stay.
	const points = await call<{ seen_by_users: number }[]>("/sql", {
		query: `select seen_by_users from comp_points cp join companies c on c.id = cp.company_id
			where c.slug = 'e2e-helix' order by seen_by_users`,
	});
	expect(points.map((p) => p.seen_by_users)).toEqual([1, 2]);
	const [bucket] = await call<{ user_count: number }[]>("/sql", {
		query: `select user_count from market_buckets mb join companies c on c.id = mb.company_id
			where c.slug = 'e2e-helix'`,
	});
	expect(bucket?.user_count).toBe(2);
	const [theirs] = await call<{ n: number }[]>("/sql", {
		query:
			"select count(*)::int as n from comp_point_sightings where user_sub = $1",
		params: [other],
	});
	expect(theirs?.n).toBe(1);

	// Signed out: the app shows the sign-in page, not the Inbox.
	await page.goto("/");
	await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Inbox" })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("access.single-admin: adminUsage gives the Admin counts and refuses anyone else", async ({
	browser,
}) => {
	await onboardUser("usage-admin@example.com", { llm: "none", admin: true });
	await onboardUser("usage-plain@example.com", { llm: "own" });
	const admin = await signedInPage(browser, "usage-admin@example.com", "/");
	const errors = collectErrors(admin);
	await expect(navLink(admin, "Admin")).toBeVisible();
	const answered = admin.waitForResponse(
		async (response) =>
			response.url().includes("/_serverFn/") &&
			(await response.text()).includes("googleGrants"),
	);
	await navLink(admin, "Admin").click();
	await expect(admin.getByTestId("admin-usage")).toBeVisible();
	await expect(admin.getByTestId("admin-home")).toContainText("Users");
	const usage = await answered;
	expect(usage.status()).toBe(200);
	expect(errors).toEqual([]);

	// The same call, made by a User who is not the Admin.
	const plain = await signedInPage(browser, "usage-plain@example.com", "/");
	await expect(navLink(plain, "Admin")).toHaveCount(0);
	const request = usage.request();
	// The function's own headers only: the cookie comes from the plain User's context.
	const headers = Object.fromEntries(
		Object.entries(await request.allHeaders()).filter(
			([name]) => name.startsWith("x-tsr") || name === "accept",
		),
	);
	const refused = await plain.request.fetch(request.url(), {
		method: request.method(),
		headers,
	});
	// Start answers a server function's error as a serialized Error, so the
	// 403 from requireAdmin arrives as its message, with no data.
	const body = await refused.text();
	expect(body).toContain('"admins only"');
	expect(body).toContain("$TSR/Error");
	expect(body).not.toContain("googleGrants");
});
