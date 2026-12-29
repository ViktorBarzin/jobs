import { expect, type Page, test } from "@playwright/test";

import {
	call,
	collectErrors,
	navLink,
	onboardUser,
	signedInPage,
} from "./fixtures";

const SCREENS = [
	{ nav: "Roles", path: /\/roles$/, heading: "Roles" },
	{ nav: "Market", path: /\/market$/, heading: "Market" },
	{ nav: "Settings", path: /\/settings\/profile$/, heading: "Settings" },
	{ nav: "Inbox", path: /\/$/, heading: "Inbox" },
] as const;

async function walk(page: Page) {
	for (const screen of SCREENS) {
		await navLink(page, screen.nav).click();
		await expect(page).toHaveURL(screen.path);
		await expect(
			page.getByRole("heading", { level: 1, name: screen.heading }),
		).toBeVisible();
		await expect(navLink(page, screen.nav)).toHaveAttribute(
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

const sidebar = (page: Page) => page.locator('[data-slot="sidebar-container"]');
const tabBar = (page: Page) => page.getByRole("navigation", { name: "Main" });

test("shell: the sidebar sits on the left at 1280 px and reaches every screen", async ({
	browser,
}) => {
	await onboardUser("desk@example.com", { llm: "own" });
	const page = await signedInPage(browser, "desk@example.com");
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	const rail = await sidebar(page).boundingBox();
	if (!rail) throw new Error("no sidebar");
	expect(rail.x).toBe(0);
	expect(rail.width).toBeLessThanOrEqual(300);
	expect(rail.height).toBeGreaterThanOrEqual(799);
	await expect(tabBar(page)).toBeHidden();
	await expect(page.getByTestId("username")).toHaveText("desk@example.com");
	await walk(page);
	await noSideScroll(page);
	expect(errors).toEqual([]);
});

test("shell: at 390 px the nav is a tab bar at the bottom, in reach of a thumb, and Settings shows the username", async ({
	browser,
}) => {
	const email = "a-long-family-member-name@example.com";
	await onboardUser(email, { llm: "own" });
	const page = await signedInPage(browser, email);
	const errors = collectErrors(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	await expect(sidebar(page)).toBeHidden();
	const nav = await tabBar(page).boundingBox();
	if (!nav) throw new Error("no nav");
	expect(nav.y + nav.height).toBeGreaterThanOrEqual(844 - 1);
	expect(nav.width).toBeGreaterThanOrEqual(389);
	for (const item of SCREENS) {
		const box = await navLink(page, item.nav).boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
	}
	await walk(page);
	await page.goto("/settings/account");
	// The sidebar's copy of the username is hidden on a phone; the page's shows.
	const user = await page.getByRole("main").getByText(email).boundingBox();
	if (!user) throw new Error("no username");
	expect(user.x + user.width).toBeLessThanOrEqual(390);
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
				document.querySelector(
					'[data-slot="sidebar-container"] a[href="/"]',
				) as Element,
			).transitionDuration,
	);
	expect(Number.parseFloat(duration)).toBeLessThan(0.001);
	expect(errors).toEqual([]);
});
