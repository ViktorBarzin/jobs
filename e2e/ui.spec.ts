import { expect, type Page, test } from "@playwright/test";

import { onboardUser, signedInPage } from "./fixtures";

/** COLOR_MODE_STORAGE_KEY in @viktorbarzin/ui/mode. */
const MODE_KEY = "viktorbarzin-ui:color-mode";

/** The first frame: the server's HTML, the stylesheet and the inline script in <head>, no app JS. */
async function blockScriptFiles(page: Page): Promise<() => number> {
	let blocked = 0;
	await page.route("**/*", (route) => {
		if (route.request().resourceType() !== "script") return route.continue();
		blocked += 1;
		return route.abort();
	});
	return () => blocked;
}

for (const width of [1280, 390]) {
	test(`mode.no-flash: at ${width} px the first frame has the stored colour mode`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await page.goto("/");
		const blocked = await blockScriptFiles(page);

		async function firstFrame(
			device: "light" | "dark",
			stored: "light" | "dark" | null,
		) {
			await page.emulateMedia({ colorScheme: device });
			await page.evaluate(
				({ key, value }) =>
					value === null
						? localStorage.removeItem(key)
						: localStorage.setItem(key, value),
				{ key: MODE_KEY, value: stored },
			);
			await page.reload();
			return page.evaluate(() => ({
				attribute: document.documentElement.getAttribute("data-theme"),
				background: getComputedStyle(document.body).backgroundColor,
			}));
		}

		const deviceLight = await firstFrame("light", null);
		const deviceDark = await firstFrame("dark", null);
		expect(deviceLight.background).not.toBe(deviceDark.background);
		expect(await firstFrame("light", "dark")).toEqual({
			attribute: "dark",
			background: deviceDark.background,
		});
		expect(await firstFrame("dark", "light")).toEqual({
			attribute: "light",
			background: deviceLight.background,
		});
		expect(blocked()).toBeGreaterThan(0);
	});
}

test("mode.switch: Settings, Account sets dark mode, and it holds after a reload", async ({
	browser,
}) => {
	await onboardUser("moody@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"moody@example.com",
		"/settings/account",
	);
	await page.emulateMedia({ colorScheme: "light" });
	await page.getByRole("button", { name: "Colour mode" }).click();
	await page.getByRole("menuitemradio", { name: "Dark" }).click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
