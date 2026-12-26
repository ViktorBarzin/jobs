import { expect, test } from "@playwright/test";

import { app } from "../src/app.config";
import {
	addUser,
	call,
	collectErrors,
	onboardUser,
	signedInPage,
} from "./fixtures";

test("access.open-signup: a signed-out visitor signs in at once and is sent to the privacy page first", async ({
	page,
}) => {
	const errors = collectErrors(page);
	await addUser("newcomer@example.com", [app.usersGroup]);
	await call("/login-as", { username: "newcomer@example.com" });
	const home = await page.goto("/");
	expect(home?.status()).toBe(200);
	await expect(
		page.getByRole("heading", { name: app.displayName, exact: true }),
	).toBeVisible();
	const signIn = page.getByRole("link", { name: "Sign in" });
	await expect(signIn).toHaveAttribute("href", "/api/auth/start?return=%2F");
	await signIn.click();
	// access.privacy-page: no approval step, the privacy page comes first.
	await expect(page).toHaveURL(/\/privacy$/);
	await page.goto("/roles");
	await expect(page).toHaveURL(/\/privacy$/);
	expect(errors).toEqual([]);
});

test("access.privacy-page: the privacy page renders signed out too", async ({
	page,
}) => {
	const res = await page.goto("/privacy");
	expect(res?.status()).toBe(200);
	await expect(page.getByRole("heading", { name: "Privacy" })).toBeVisible();
});

test("a User with an LLM Key signs in and sees the empty Inbox", async ({
	browser,
}) => {
	await onboardUser("member@example.com", { llm: "own" });
	const page = await signedInPage(browser, "member@example.com");
	const errors = collectErrors(page);
	await expect(page.getByTestId("username")).toHaveText("member@example.com");
	await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	expect(errors).toEqual([]);
});

test("llm.no-key-no-mail: a User with no LLM Key sees the Inbox message linking to Settings", async ({
	browser,
}) => {
	await onboardUser("nokey@example.com", { llm: "none" });
	const page = await signedInPage(browser, "nokey@example.com");
	const blocked = page.getByTestId("inbox-blocked");
	await expect(blocked).toBeVisible();
	await blocked.getByRole("link", { name: /LLM Key/ }).click();
	await expect(page).toHaveURL(/\/settings\/llm$/);
});

test("llm.admin-house-model: the Admin needs no LLM Key and has the admin pages", async ({
	browser,
}) => {
	await onboardUser("boss@example.com", { llm: "none", admin: true });
	const page = await signedInPage(browser, "boss@example.com");
	await expect(page.getByTestId("inbox-empty")).toBeVisible();
	await page.getByTestId("nav-admin").click();
	await expect(page.getByTestId("admin-home")).toBeVisible();
});

test("access.single-admin: the admin pages refuse a User who is not the Admin", async ({
	browser,
}) => {
	await onboardUser("plain@example.com", { llm: "own" });
	const page = await signedInPage(browser, "plain@example.com", "/admin");
	await expect(page.getByRole("alert")).toContainText("admins only");
	await expect(page.getByTestId("nav-admin")).toHaveCount(0);
});

test("a homelab account outside the users group waits on /pending until the Admin adds it", async ({
	browser,
}) => {
	await addUser("asker@example.com", []);
	const asker = await signedInPage(browser, "asker@example.com");
	await expect(asker).toHaveURL(/\/pending$/);
	await expect(asker.getByTestId("access-pending")).toContainText(
		"asker@example.com",
	);
	await call("/grant", { username: "asker@example.com" });
	await asker.getByRole("button", { name: "Check again" }).click();
	await expect(asker.getByTestId("access-granted")).toBeVisible();
	await asker.getByRole("link", { name: `Open ${app.displayName}` }).click();
	await expect(asker).toHaveURL(/\/privacy$/);
});
