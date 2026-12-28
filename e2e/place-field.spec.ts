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
