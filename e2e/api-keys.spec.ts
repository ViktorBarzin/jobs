import { expect, test } from "@playwright/test";

import { call, collectErrors, onboardUser, signedInPage } from "./fixtures";

interface NoreplyRecord {
	to: string;
	subject: string;
	text: string;
	from: string;
}

async function keyRows(sub: string): Promise<{ row: string }[]> {
	return call<{ row: string }[]>("/sql", {
		query:
			"select row_to_json(k)::text as row from api_keys k where user_sub = $1",
		params: [sub],
	});
}

async function mailsTo(address: string): Promise<NoreplyRecord[]> {
	const outbox = await call<NoreplyRecord[]>("/fake/noreply-outbox");
	return outbox.filter((mail) => mail.to === address);
}

test("apikey.create: make a key, see it once, list it, get one mail without it, revoke it", async ({
	browser,
}) => {
	const email = "agent-keys@example.com";
	const sub = await onboardUser(email, { llm: "own" });
	const page = await signedInPage(browser, email, "/settings/api-keys");
	const errors = collectErrors(page);

	await expect(page.getByTestId("api-key-none")).toBeVisible();
	await page.getByLabel("Name").fill("Claude on my laptop");
	await page.getByRole("radio", { name: "Full" }).check();
	await expect(page.getByRole("radio", { name: "90 days" })).toBeChecked();
	await page.getByRole("button", { name: "Make key" }).click();

	// apikey.shown-once: the key is on the page now, and only now.
	const secret = page.getByTestId("api-key-secret");
	await expect(secret).toHaveValue(/^jobs_[A-Za-z0-9_-]{43}$/);
	const key = await secret.inputValue();

	// apikey.list: name, kind, created, last used and expiry.
	const row = page.getByTestId("api-key-row");
	await expect(row).toHaveCount(1);
	await expect(row).toContainText("Claude on my laptop");
	await expect(row).toContainText("Full");
	await expect(row).toContainText("Created");
	await expect(row).toContainText("Never used");
	await expect(row).toContainText("Expires");
	await expect(row).not.toContainText(key);

	// apikey.stored-hashed: the row has no key in it.
	const rows = await keyRows(sub);
	expect(rows).toHaveLength(1);
	expect(rows[0]?.row).not.toContain(key);
	expect(rows[0]?.row).not.toContain(key.slice(9));

	// apikey.creation-mail: one mail, from noreply@, naming the key, never holding it.
	await expect.poll(async () => (await mailsTo(email)).length).toBe(1);
	const [mail] = await mailsTo(email);
	expect(mail?.from).toBe("Jobs <noreply@viktorbarzin.me>");
	expect(mail?.subject).toContain("Claude on my laptop");
	expect(mail?.text).toContain("Kind: Full");
	expect(JSON.stringify(mail)).not.toContain(key);

	await page.getByRole("button", { name: "Done" }).click();
	await expect(page.getByTestId("api-key-secret")).toHaveCount(0);
	await page.reload();
	await expect(page.getByTestId("api-key-row")).toHaveCount(1);
	await expect(page.locator("body")).not.toContainText(key);

	// apikey.revoke
	await page
		.getByRole("button", { name: "Revoke Claude on my laptop" })
		.click();
	await expect(page.getByTestId("api-key-row")).toHaveAttribute(
		"data-state",
		"revoked",
	);
	await expect(page.getByTestId("api-key-state")).toHaveText("Revoked");
	const [revoked] = await call<{ revoked: boolean }[]>("/sql", {
		query:
			"select revoked_at is not null as revoked from api_keys where user_sub = $1",
		params: [sub],
	});
	expect(revoked?.revoked).toBe(true);
	expect(errors).toEqual([]);
});

test("apikey.create: a Read only key that never expires says so in the list", async ({
	browser,
}) => {
	const email = "agent-keys-read@example.com";
	await onboardUser(email, { llm: "own" });
	const page = await signedInPage(browser, email, "/settings/api-keys");
	const errors = collectErrors(page);
	await page.getByLabel("Name").fill("nightly script");
	await page.getByRole("radio", { name: "Read only" }).check();
	await page.getByRole("radio", { name: "Never" }).check();
	await page.getByRole("button", { name: "Make key" }).click();
	await expect(page.getByTestId("api-key-secret")).toBeVisible();
	const row = page.getByTestId("api-key-row");
	await expect(row).toContainText("Read only");
	await expect(row).toContainText("Never expires");
	expect(errors).toEqual([]);
});
