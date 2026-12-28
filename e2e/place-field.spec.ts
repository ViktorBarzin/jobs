import { expect, test } from "@playwright/test";

import { onboardUser, signedInPage } from "./fixtures";

test("profile.location-search: Enter adds a match for what is typed, never the previous query's", async ({
	browser,
}) => {
	await onboardUser("enter-stale@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"enter-stale@example.com",
		"/settings/profile",
	);
	// Hold the "paris" search, so the list still shows the "par" matches
	// when Enter is pressed.
	let releaseParis = () => {};
	const parisHeld = new Promise<void>((resolve) => {
		releaseParis = resolve;
	});
	await page.route(/\/_serverFn\//, async (route) => {
		if (decodeURIComponent(route.request().url()).includes('"paris"'))
			await parisHeld;
		await route.continue();
	});

	const field = page.getByLabel("Target locations", { exact: true });
	const matches = page.getByRole("listbox", {
		name: "Target locations, matches",
	});
	await field.fill("par");
	await expect(matches.getByRole("option").first()).toContainText("Paraguay");
	await field.pressSequentially("is");
	await field.press("Enter");
	await expect(page.getByTestId("place-chip")).toHaveCount(0);

	releaseParis();
	await expect(matches.getByRole("option").first()).toContainText("Paris");
	await field.press("Enter");
	await expect(page.getByTestId("place-chip")).toHaveText([/^Paris, France/]);
});

test("profile.location-search: removing a chip by click leaves the search box unfocused, so a phone keeps its keyboard down; Backspace in the empty box removes the last chip", async ({
	browser,
}) => {
	await onboardUser("chip-remove@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"chip-remove@example.com",
		"/settings/profile",
	);
	const field = page.getByLabel("Target locations", { exact: true });
	const chips = page.getByTestId("place-chip");
	await field.fill("zur");
	await page.getByRole("option", { name: /^Zürich, Switzerland/ }).click();
	await field.fill("paris");
	await page.getByRole("option", { name: /^Paris, France/ }).click();
	await expect(chips).toHaveCount(2);

	await page
		.getByRole("button", { name: "Remove Zürich, Switzerland" })
		.click();
	await expect(chips).toHaveText([/^Paris, France/]);
	await expect(field).not.toBeFocused();

	await field.focus();
	await field.press("Backspace");
	await expect(chips).toHaveCount(0);
	await expect(field).toBeFocused();
});
