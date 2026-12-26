import { expect, test } from "@playwright/test";

import { collectErrors } from "./fixtures";

/** Words in a text, split on white space. */
function wordCount(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

test("agents.guide: /agents opens signed out with 200, under 300 words, keys, MCP, REST and the OpenAPI link", async ({
	page,
}) => {
	const errors = collectErrors(page);
	const response = await page.goto("/agents");
	expect(response?.status()).toBe(200);
	const guide = page.getByTestId("agents-guide");
	await expect(
		guide.getByRole("heading", { level: 1, name: "Agents" }),
	).toBeVisible();
	for (const name of ["Make an API Key", "Connect over MCP", "Or call REST"])
		await expect(guide.getByRole("heading", { name })).toBeVisible();
	await expect(guide).toContainText("claude mcp add --transport http jobs");
	await expect(guide).toContainText("/api/mcp");
	await expect(guide).toContainText(
		'--header "Authorization: Bearer jobs_..."',
	);
	const openapi = guide.getByRole("link", { name: "OpenAPI document" });
	await expect(openapi).toHaveAttribute("href", "/api/v1/openapi.json");
	expect(wordCount((await guide.textContent()) ?? "")).toBeLessThan(300);
	const doc = await page.request.get("/api/v1/openapi.json");
	expect(doc.status()).toBe(200);
	expect((await doc.json()).openapi).toBe("3.1.0");
	expect(errors).toEqual([]);
});

test("agents.guide: on a 390 px phone the commands scroll inside their box, not the page", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/agents");
	await expect(page.getByTestId("agents-guide")).toBeVisible();
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});
