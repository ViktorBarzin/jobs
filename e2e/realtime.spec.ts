import { expect, test } from "@playwright/test";

import { call, onboardUser, runJob, signedInPage } from "./fixtures";

test("a Recruiter Thread written with NOTIFY shows in both open tabs within 2 s, without a reload", async ({
	browser,
}) => {
	await onboardUser("twotabs@example.com", { llm: "own" });
	const a = await signedInPage(browser, "twotabs@example.com");
	const b = await signedInPage(browser, "twotabs@example.com");
	await expect(a.getByTestId("inbox-empty")).toBeVisible();
	await expect(b.getByTestId("inbox-empty")).toBeVisible();
	// Let both EventSources open before the write.
	await b.waitForTimeout(500);
	let reloaded = false;
	for (const page of [a, b])
		page.on("framenavigated", () => {
			reloaded = true;
		});

	await call("/seed-thread", {
		username: "twotabs@example.com",
		notify: true,
		company: "Fan-out Analytics",
	});
	for (const page of [a, b])
		await expect(page.getByTestId("inbox-threads")).toContainText(
			"Fan-out Analytics",
			{ timeout: 2_000 },
		);
	expect(reloaded).toBe(false);
});

test("after the LISTEN connection is killed, an open tab resyncs and shows a silent write", async ({
	browser,
}) => {
	await onboardUser("resync@example.com", { llm: "own" });
	const b = await signedInPage(browser, "resync@example.com");
	await expect(b.getByTestId("inbox-empty")).toBeVisible();
	await b.waitForTimeout(500);

	// A write that sends no NOTIFY: only a resync can bring it to the page.
	await call("/seed-thread", {
		username: "resync@example.com",
		notify: false,
		company: "Written While Nobody Listened",
	});
	await b.waitForTimeout(500);
	await expect(b.getByTestId("inbox-empty")).toBeVisible();

	await call("/kill-listen");
	await expect(b.getByTestId("inbox-threads")).toContainText(
		"Written While Nobody Listened",
		{ timeout: 15_000 },
	);
});

test("the built worker runs beside the server: a job completes, and a failing job fails only itself", async () => {
	const sweep = await runJob("maintenance.sweep");
	expect(sweep.state).toBe("completed");
	const bad = await runJob(
		"research.run",
		{ researchId: "not-a-uuid" },
		{ raw: true },
	);
	expect(bad.state).toBe("failed");
	expect(JSON.stringify(bad.output)).toContain("invalid payload");
	expect((await runJob("maintenance.sweep")).state).toBe("completed");
});
