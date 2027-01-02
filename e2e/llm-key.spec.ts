import { expect, test } from "@playwright/test";

import {
	call,
	collectErrors,
	navLink,
	onboardUser,
	signedInPage,
} from "./fixtures";

interface LlmCall {
	purpose: string;
	backend: string;
	model: string;
	outcome: string;
}

async function keyChecks(model: string): Promise<LlmCall[]> {
	const calls = await call<LlmCall[]>("/fake/llm-calls");
	return calls.filter((c) => c.purpose === "key_check" && c.model === model);
}

async function keyRows(sub: string) {
	return call<{ kind: string; model: string; secret: string }[]>("/sql", {
		query:
			"select kind, model, encode(secret, 'escape') as secret from llm_keys where user_sub = $1",
		params: [sub],
	});
}

test("llm.user-key: a key the provider refuses shows the provider's message and stores nothing", async ({
	browser,
}) => {
	const sub = await onboardUser("refused@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"refused@example.com",
		"/settings/llm",
	);
	const errors = collectErrors(page);
	await expect(page.getByTestId("llm-key-none")).toBeVisible();
	await page.getByRole("radio", { name: "OpenAI-compatible" }).check();
	await page.getByLabel("Base URL").fill("https://api.groq.com/openai/v1");
	await page.getByLabel("Key").fill("fixture-refuse-e2e-123");
	await page.getByLabel("Model").fill("refused-model-e2e");
	await page.getByRole("button", { name: "Check and save" }).click();

	await expect(page.getByTestId("llm-key-error")).toContainText(
		"Incorrect API key provided",
	);
	expect(await keyRows(sub)).toEqual([]);
	// One test call, refused, and nothing more.
	expect(await keyChecks("refused-model-e2e")).toEqual([
		expect.objectContaining({ outcome: "error", backend: "openai_compatible" }),
	]);
	await expect(page.getByTestId("llm-key-none")).toBeVisible();
	expect(errors).toEqual([]);
});

test("llm.user-key: a working key is checked with one call, stored encrypted, and opens the Inbox", async ({
	browser,
}) => {
	const sub = await onboardUser("keyed@example.com", { llm: "none" });
	const page = await signedInPage(browser, "keyed@example.com", "/");
	const errors = collectErrors(page);
	await expect(page.getByTestId("inbox-blocked")).toBeVisible();
	await page.getByRole("link", { name: /LLM Key/ }).click();
	await expect(page).toHaveURL(/\/settings\/llm$/);

	await page.getByRole("radio", { name: "Anthropic" }).check();
	await expect(page.getByLabel("Base URL")).toHaveCount(0);
	await page.getByLabel("Key").fill("sk-ant-e2e-secret-777");
	await page.getByLabel("Model").fill("claude-haiku-e2e");
	await page.getByRole("button", { name: "Check and save" }).click();

	const current = page.getByTestId("llm-key-current");
	await expect(current).toContainText("Anthropic");
	await expect(page.getByTestId("llm-key-model")).toHaveText(
		"claude-haiku-e2e",
	);
	expect(await keyChecks("claude-haiku-e2e")).toHaveLength(1);
	// mailbox.encrypted-credentials: never on the page, never plain in the row.
	await expect(page.locator("body")).not.toContainText("sk-ant-e2e-secret-777");
	await expect(page.getByLabel("Key")).toHaveValue("");
	const [row] = await keyRows(sub);
	expect(row?.kind).toBe("anthropic");
	expect(row?.secret).not.toContain("sk-ant-e2e-secret-777");

	// llm.no-key-no-mail, key side: with a key the Inbox opens.
	await navLink(page, "Inbox").click();
	await expect(page.getByTestId("inbox-empty")).toBeVisible();

	// Deleting the key closes it again.
	await page.goto("/settings/llm");
	await page.getByRole("button", { name: "Delete key" }).click();
	await expect(page.getByTestId("llm-key-none")).toBeVisible();
	expect(await keyRows(sub)).toEqual([]);
	await navLink(page, "Inbox").click();
	await expect(page.getByTestId("inbox-blocked")).toBeVisible();
	expect(errors).toEqual([]);
});

test("llm.user-key: a base URL inside the homelab is refused before any call", async ({
	browser,
}) => {
	const sub = await onboardUser("prober@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"prober@example.com",
		"/settings/llm",
	);
	await page.getByLabel("Base URL").fill("https://10.0.0.5/v1");
	await page.getByLabel("Key").fill("gsk-probe");
	await page.getByLabel("Model").fill("probe-model-e2e");
	await page.getByRole("button", { name: "Check and save" }).click();
	await expect(page.getByTestId("llm-key-error")).toContainText(
		"private network",
	);
	expect(await keyChecks("probe-model-e2e")).toEqual([]);
	expect(await keyRows(sub)).toEqual([]);
});

test("llm.admin-house-model: the Admin's Settings shows House model and no key form", async ({
	browser,
}) => {
	await onboardUser("house@example.com", { llm: "none", admin: true });
	const page = await signedInPage(
		browser,
		"house@example.com",
		"/settings/llm",
	);
	await expect(page.getByTestId("house-model")).toContainText("House model");
	await expect(
		page.getByRole("button", { name: "Check and save" }),
	).toHaveCount(0);
});
