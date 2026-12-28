import { expect, test } from "@playwright/test";

import {
	call,
	collectErrors,
	onboardUser,
	runJob,
	signedInPage,
} from "./fixtures";

/**
 * Seeded Roles have no Places until `roles.match-places` runs, as after
 * the migration that added them (`jobs.place-match`).
 */
async function matchPlaces(): Promise<void> {
	expect((await runJob("roles.match-places")).state).toBe("completed");
}

/**
 * Roles (quickstart Q10): the catalogue ranked for the Profile, Add company
 * through to a collect.ats run against the fixture boards, and the Admin's
 * Job Sources screen. Other specs share this database, so each test finds
 * its own Roles by searching for its own company names.
 */

async function seedRole(input: {
	company: string;
	title: string;
	location: string;
	level: string;
	remote: string | null;
	hoursAgo: number;
	pay?: [number, number];
}): Promise<string> {
	const slug = input.company.toLowerCase().replace(/[^a-z0-9]+/g, "-");
	const applyUrl = `https://jobs.example/${slug}/apply`;
	await call("/sql", {
		query: `with c as (
				insert into companies (slug, display_name) values ($1, $2)
				on conflict (slug) do update set display_name = excluded.display_name
				returning id
			)
			insert into roles (company_id, job_source_id, external_id, title, location,
				remote_policy, level, apply_url, pay_min, pay_max, pay_currency, dedup_key, first_seen_at, last_seen_at)
			select c.id, s.id, $1, $3, $4, $5, $6, $7, $8, $9, $10, substr(md5($1), 1, 16),
				now() - make_interval(hours => $11), now()
			from c, job_sources s where s.slug = 'greenhouse'`,
		params: [
			slug,
			input.company,
			input.title,
			input.location,
			input.remote,
			input.level,
			applyUrl,
			input.pay?.[0] ?? null,
			input.pay?.[1] ?? null,
			input.pay ? "GBP" : null,
			input.hoursAgo,
		],
	});
	return applyUrl;
}

test("jobs.rank-by-profile, jobs.place-match: a Profile of senior + London sees London senior Roles first, each with its apply link", async ({
	browser,
}) => {
	const sub = await onboardUser("ranker@example.com", { llm: "own" });
	await call("/sql", {
		query: `update profiles set level = 'senior', target_places = '{city:2643743}' where user_sub = $1`,
		params: [sub],
	});
	const alpha = await seedRole({
		company: "Zebrafin Alpha",
		title: "Senior Platform Engineer",
		location: "London, UK",
		level: "senior",
		remote: "hybrid",
		hoursAgo: 2,
		pay: [182000, 240000],
	});
	await seedRole({
		company: "Zebrafin Epsilon",
		title: "Senior Backend Engineer",
		location: "London",
		level: "senior",
		remote: null,
		hoursAgo: 30,
	});
	await seedRole({
		company: "Zebrafin Beta",
		title: "Staff Engineer",
		location: "London",
		level: "staff",
		remote: "onsite",
		hoursAgo: 1,
	});
	await seedRole({
		company: "Zebrafin Delta",
		title: "Engineer",
		location: "Remote",
		level: "mid",
		remote: "remote",
		hoursAgo: 5,
	});
	await seedRole({
		company: "Zebrafin Gamma",
		title: "Senior Engineer",
		location: "Berlin, Germany",
		level: "senior",
		remote: null,
		hoursAgo: 1,
	});
	await matchPlaces();

	const page = await signedInPage(browser, "ranker@example.com", "/roles");
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 900 });
	await expect(
		page.getByRole("heading", { level: 1, name: "Roles" }),
	).toBeVisible();
	await page.getByLabel("Search").fill("Zebrafin");
	const rows = page.getByTestId("role-row");
	await expect(rows).toHaveCount(3);
	await expect(rows.getByTestId("role-company")).toHaveText([
		"Zebrafin Alpha",
		"Zebrafin Epsilon",
		"Zebrafin Beta",
	]);
	const first = rows.first();
	await expect(first.getByTestId("role-title")).toHaveText(
		"Senior Platform Engineer",
	);
	await expect(first.getByTestId("role-location")).toHaveText("London, UK");
	await expect(first.getByTestId("role-remote")).toHaveText("Hybrid");
	await expect(first.getByTestId("role-level")).toHaveText("Senior");
	await expect(first.getByTestId("role-pay")).toHaveText("£182k to £240k");
	const apply = first.getByTestId("role-apply");
	await expect(apply).toHaveAttribute("href", alpha);
	await expect(apply).toHaveAttribute("target", "_blank");
	await expect(rows.nth(1).getByTestId("role-pay")).toHaveText("not stated");
	// Berlin and the remote Role are outside the Profile's Places until "Any location".
	await page.getByLabel("Location").selectOption("any");
	await expect(rows).toHaveCount(5);
	await expect(page.getByText("Zebrafin Gamma")).toBeVisible();
	expect(errors).toEqual([]);
});

test("jobs.place-match (US1 scenario 15): on a phone, choosing Zurich and Remote, Switzerland shows the Roles in Zurich and the remote ones open to Switzerland, however spelled", async ({
	browser,
}) => {
	await onboardUser("zurich-roles@example.com", { llm: "own" });
	for (const [company, location, remote, hoursAgo] of [
		["Quokka Umlaut", "Zürich", null, 1],
		["Quokka Coded", "Zurich, CH", "hybrid", 2],
		["Quokka Remote", "Remote (Switzerland)", "remote", 3],
		["Quokka Geneva", "Geneva, Switzerland", null, 1],
		["Quokka Hybrid", "Hybrid", "hybrid", 1],
	] as const)
		await seedRole({
			company,
			title: "Senior Engineer",
			location,
			level: "senior",
			remote,
			hoursAgo,
		});
	await matchPlaces();

	const page = await signedInPage(
		browser,
		"zurich-roles@example.com",
		"/roles",
	);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByTestId("roles-filters-open").click();
	await page.getByLabel("Search").fill("Quokka");
	await page.getByLabel("Location").selectOption("places");
	const field = page.getByTestId("roles-places");
	await expect(field).toContainText(
		"Until you choose a place, your Profile's places apply.",
	);
	await field.getByLabel("Places", { exact: true }).fill("zur");
	const zurich = field.getByRole("option", { name: /^Zürich, Switzerland/ });
	// profile.location-search: rows a thumb can hit.
	expect((await zurich.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	await zurich.click();
	await field.getByLabel("Places", { exact: true }).fill("remote swi");
	await field.getByRole("option", { name: /^Remote, Switzerland/ }).click();
	const chips = field.getByTestId("place-chip");
	await expect(chips).toHaveText([
		"Zürich, Switzerland×",
		"Remote, Switzerland×",
	]);
	await expect(field).not.toContainText("Until you choose a place");
	const remove = field.getByRole("button", {
		name: "Remove Zürich, Switzerland",
	});
	expect((await remove.boundingBox())?.height).toBeGreaterThanOrEqual(44);
	await expect(field).toContainText("Places from GeoNames");
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	await page.getByRole("button", { name: "Show Roles" }).click();

	const rows = page.getByTestId("role-row");
	await expect(rows).toHaveCount(3);
	await expect(rows.getByTestId("role-company")).toHaveText([
		"Quokka Umlaut",
		"Quokka Coded",
		"Quokka Remote",
	]);
	expect(errors).toEqual([]);
});

test("jobs.rank-by-profile: on a phone the filters open as a sheet", async ({
	browser,
}) => {
	await onboardUser("phone-roles@example.com", { llm: "own" });
	const page = await signedInPage(browser, "phone-roles@example.com", "/roles");
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(
		page.getByRole("heading", { level: 1, name: "Roles" }),
	).toBeVisible();
	const filters = page.getByTestId("roles-filters");
	await expect(filters).toBeHidden();
	await page.getByTestId("roles-filters-open").click();
	await expect(filters).toBeVisible();
	await page.getByLabel("Has pay").check();
	await page.getByRole("button", { name: "Show Roles" }).click();
	await expect(filters).toBeHidden();
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});

test("jobs.add-company: a Greenhouse board added by one User gives Roles to another after collect.ats; an unsupported address is refused", async ({
	browser,
}) => {
	await onboardUser("adder@example.com", { llm: "own" });
	await onboardUser("reader@example.com", { llm: "none" });
	const page = await signedInPage(browser, "adder@example.com", "/roles");
	const errors = collectErrors(page);
	await expect(
		page.getByRole("heading", { level: 1, name: "Roles" }),
	).toBeVisible();
	const address = page.getByLabel("Job board address");

	await address.fill("https://www.examplecorp.com/careers");
	await page.getByRole("button", { name: "Add company" }).click();
	const refused = page.getByTestId("add-company-refused");
	await expect(refused).toContainText("Jobs cannot read that address");
	await expect(refused).toContainText("https://boards.greenhouse.io/<company>");
	await expect(refused).toContainText("https://jobs.lever.co/<company>");
	await expect(refused).toContainText("https://jobs.ashbyhq.com/<company>");

	await address.fill("https://boards.greenhouse.io/examplecorp");
	await page.getByRole("button", { name: "Add company" }).click();
	await expect(page.getByTestId("add-company-done")).toContainText(
		"Added Examplecorp",
	);

	const job = await runJob("collect.ats");
	expect(job.state).toBe("completed");
	const calls = await call<{ url: string }[]>("/fake/http-calls");
	expect(calls.map((c) => c.url)).toContain(
		"https://boards-api.greenhouse.io/v1/boards/examplecorp/jobs?content=true",
	);

	const reader = await signedInPage(browser, "reader@example.com", "/roles");
	await reader.getByLabel("Search").fill("Examplecorp");
	await reader.getByLabel("Location").selectOption("any");
	const rows = reader.getByTestId("role-row");
	await expect(rows).toHaveCount(3);
	await expect(rows.getByTestId("role-title")).toContainText([
		"Senior Backend Engineer",
	]);
	await expect(
		rows
			.filter({ hasText: "Senior Backend Engineer" })
			.getByTestId("role-apply"),
	).toHaveAttribute(
		"href",
		"https://job-boards.greenhouse.io/examplecorp/jobs/9100001",
	);
	expect(errors).toEqual([]);
});

test("jobs.sources: the Admin sees each Job Source's last run and can run one now", async ({
	browser,
}) => {
	await onboardUser("sources-admin@example.com", { llm: "none", admin: true });
	await call("/sql", {
		query: `insert into companies (slug, display_name, ats_type, ats_id)
			values ('examplecorp', 'Examplecorp', 'greenhouse', 'examplecorp')
			on conflict do nothing`,
	});
	// levels.fyi answers 202 since 2026-11-15: whichever board company comes first gets it.
	const boards = await call<{ slug: string }[]>("/sql", {
		query: "select slug from companies where ats_type is not null",
	});
	for (const { slug } of boards)
		await call("/fake/http-override", {
			key: `https://www.levels.fyi/companies/${slug}/salaries/software-engineer.md`,
			fixture: { status: 202, body: "" },
		});
	const before = (await call<unknown[]>("/fake/http-calls")).length;
	const levels = await runJob("collect.levels_fyi");
	expect(levels.state).toBe("completed");
	expect((await call<unknown[]>("/fake/http-calls")).length - before).toBe(1);

	const page = await signedInPage(
		browser,
		"sources-admin@example.com",
		"/admin/sources",
	);
	const errors = collectErrors(page);
	const card = page.getByTestId("job-source-levels_fyi");
	await expect(card).toContainText("levels.fyi");
	await expect(card).toContainText("blocked");
	await expect(card).toContainText("HTTP 202 from www.levels.fyi");
	await page
		.getByTestId("job-source-hn")
		.getByRole("button", { name: "Run now" })
		.click();
	await expect(page.getByText("HN Who's Hiring: run queued.")).toBeVisible();

	// The blocked Job Source shows under the Roles list for every User.
	await page.goto("/roles");
	await expect(page.getByTestId("source-notices")).toContainText(
		"Job Source · levels.fyi: blocked since",
	);
	expect(errors).toEqual([]);
});
