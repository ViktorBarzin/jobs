import { expect, type Page, test } from "@playwright/test";

import { call, collectErrors, onboardUser, signedInPage } from "./fixtures";

const SCREENS = [
	{ nav: "nav-roles", path: /\/roles$/, heading: "Roles" },
	{ nav: "nav-market", path: /\/market$/, heading: "Market" },
	{ nav: "nav-settings", path: /\/settings\/profile$/, heading: "Settings" },
	{ nav: "nav-inbox", path: /\/$/, heading: "Inbox" },
] as const;

async function walk(page: Page) {
	for (const screen of SCREENS) {
		await page.getByTestId(screen.nav).click();
		await expect(page).toHaveURL(screen.path);
		await expect(
			page.getByRole("heading", { level: 1, name: screen.heading }),
		).toBeVisible();
		await expect(page.getByTestId(screen.nav)).toHaveAttribute(
			"aria-current",
			"page",
		);
	}
}

async function noSideScroll(page: Page) {
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
}

test("the navy rail sits on the left at 1280 px and reaches every screen", async ({
	browser,
}) => {
	await onboardUser("desk@example.com", { llm: "own" });
	const page = await signedInPage(browser, "desk@example.com");
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	const rail = await page.getByRole("banner").boundingBox();
	const nav = await page
		.getByRole("navigation", { name: "Main" })
		.boundingBox();
	if (!rail || !nav) throw new Error("no rail");
	expect(rail.x).toBe(0);
	expect(rail.width).toBeLessThanOrEqual(200);
	expect(rail.height).toBeGreaterThanOrEqual(799);
	expect(nav.x + nav.width).toBeLessThanOrEqual(rail.width);
	expect(nav.y).toBeLessThan(200);
	await walk(page);
	await noSideScroll(page);
	expect(errors).toEqual([]);
});

test("under 850 px the nav is a bar at the bottom, in reach of a thumb, and the username fits", async ({
	browser,
}) => {
	const email = "a-long-family-member-name@example.com";
	await onboardUser(email, { llm: "own" });
	const page = await signedInPage(browser, email);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	const nav = await page
		.getByRole("navigation", { name: "Main" })
		.boundingBox();
	if (!nav) throw new Error("no nav");
	expect(nav.y + nav.height).toBeGreaterThanOrEqual(844 - 1);
	expect(nav.width).toBeGreaterThanOrEqual(389);
	for (const item of SCREENS) {
		const box = await page.getByTestId(item.nav).boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
	}
	const user = await page.getByTestId("username").boundingBox();
	if (!user) throw new Error("no username");
	expect(user.x + user.width).toBeLessThanOrEqual(390);
	await walk(page);
	await noSideScroll(page);
	expect(errors).toEqual([]);
});

test("the shell honours reduced motion", async ({ browser }) => {
	await onboardUser("still@example.com", { llm: "own" });
	const context = await browser.newContext({ reducedMotion: "reduce" });
	const page = await context.newPage();
	const errors = collectErrors(page);
	await call("/login-as", { username: "still@example.com" });
	await page.goto("/api/auth/start?return=%2F");
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	const duration = await page.evaluate(
		() =>
			getComputedStyle(
				document.querySelector("a[data-testid=nav-inbox]") ?? document.body,
			).transitionDuration,
	);
	expect(Number.parseFloat(duration)).toBeLessThan(0.001);
	expect(errors).toEqual([]);
});
