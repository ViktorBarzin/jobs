import { expect, type Page, test } from "@playwright/test";

import { call, collectErrors, onboardUser, signedInPage } from "./fixtures";

interface ProfileRow {
	brief: string | null;
	level: string | null;
	floor_gbp: string | null;
	target_places: string[];
	stack: string[];
	/** jsonb as text: the app's driver stores some values as JSON strings. */
	probe_topics: string;
}

async function profileRow(sub: string): Promise<ProfileRow | undefined> {
	const [row] = await call<ProfileRow[]>("/sql", {
		query:
			"select brief, level, floor_gbp, target_places, stack, probe_topics #>> '{}' as probe_topics from profiles where user_sub = $1",
		params: [sub],
	});
	return row;
}

async function interviewStates(sub: string): Promise<string[]> {
	const rows = await call<{ state: string }[]>("/sql", {
		query:
			"select state from setup_interviews where user_sub = $1 order by created_at",
		params: [sub],
	});
	return rows.map((r) => r.state);
}

async function expectRound(page: Page, round: number): Promise<void> {
	const panel = page.getByTestId("interview");
	await expect(panel).toHaveAttribute("data-state", "asking", {
		timeout: 20_000,
	});
	await expect(panel).toContainText(`Round ${round} of at most 5`);
}

test("interview.cards: start, answer 2 rounds, edit the proposal; only Save writes the Brief and Profile", async ({
	browser,
}) => {
	const sub = await onboardUser("iv-full@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"iv-full@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Start Setup Interview" }).click();

	// Round 1: question cards, 2 to 4 options, exactly one Recommended each.
	await expectRound(page, 1);
	const cards = page.getByTestId("question-card");
	// The model's two cards, then the Probe Topics card Jobs adds.
	await expect(cards).toHaveCount(3);
	await expect(cards.nth(2)).toContainText(
		"Your Probe Reply always asks for the pay band. What else should it ask the recruiter about?",
	);
	await cards
		.nth(2)
		.getByRole("radio", {
			name: "Level, location, the team and who it reports to",
		})
		.check();
	for (const card of await cards.all()) {
		const options = await card.getByRole("radio").count();
		// The options plus "Only my own words".
		expect(options - 1).toBeGreaterThanOrEqual(2);
		expect(options - 1).toBeLessThanOrEqual(4);
		await expect(card.getByTestId("recommended")).toHaveCount(1);
	}
	await expect(
		cards.first().getByRole("radio", { name: /Staff platform or infra/ }),
	).toBeChecked();
	await cards.nth(1).getByRole("radio", { name: "Only my own words" }).check();
	await expect(page.getByRole("button", { name: "Answer" })).toBeDisabled();
	await page
		.getByLabel("Your own words: What total pay makes a move worth it?")
		.fill("At least £320k total");
	await page.getByRole("button", { name: "Answer" }).click();

	// Round 2 follows; then the proposal.
	await expectRound(page, 2);
	await expect(page.getByTestId("question-card").first()).toContainText(
		"Which companies count as Fit?",
	);
	await page.getByRole("button", { name: "Answer" }).click();
	const proposal = page.getByTestId("interview-proposal");
	await expect(proposal).toBeVisible({ timeout: 20_000 });

	// interview.proposal: nothing saved yet.
	expect((await profileRow(sub))?.brief).toBeNull();
	expect((await profileRow(sub))?.level).toBe("senior");

	const brief = page.getByLabel("Proposed Brief");
	await expect(brief).toHaveValue(/Staff platform or infra/);
	await brief.fill("Staff infra roles at AI labs and trading firms.");
	await expect(page.getByLabel("Proposed level")).toHaveValue("staff");
	await page.getByLabel("Proposed level").selectOption("principal");
	// The proposed Floor stays hidden until asked for.
	await expect(proposal.getByTestId("floor-hidden")).toBeVisible();
	await proposal.getByRole("button", { name: "Show my Floor" }).click();
	await expect(proposal.getByLabel("Floor")).toHaveValue("300000");
	await proposal.getByLabel("Floor").fill("310k");
	// profile.location-search: the model's names came back as Places.
	const places = proposal.getByTestId("place-chip");
	await expect(places).toHaveText([
		"London, United Kingdom×",
		"Remote, United Kingdom×",
	]);
	await proposal
		.getByRole("button", { name: "Remove Remote, United Kingdom" })
		.click();
	await proposal.getByLabel("Target locations", { exact: true }).fill("zur");
	await proposal.getByRole("option", { name: /^Zürich, Switzerland/ }).click();
	await page.getByLabel("Proposed stack").fill("Rust, Kubernetes");
	// interview.topics-card: the proposed Probe Topics, editable.
	const topics = proposal.getByTestId("probe-topics");
	await expect(
		topics.getByRole("checkbox", { name: "Who the role reports to" }),
	).toBeChecked();
	await expect(topics.getByLabel("Own topic 1")).toHaveValue(
		"whether the team works in Rust",
	);
	await topics
		.getByRole("checkbox", { name: "The team and what it owns" })
		.uncheck();
	await topics
		.getByRole("checkbox", { name: "Visa sponsorship and relocation support" })
		.check();
	await proposal.getByRole("button", { name: "Save" }).click();

	// Saved: the interview closes and the Brief shows in Settings.
	await expect(page.getByTestId("interview-start")).toBeVisible();
	await expect(page.getByLabel("Brief", { exact: true })).toHaveValue(
		"Staff infra roles at AI labs and trading firms.",
	);
	const row = await profileRow(sub);
	expect({
		brief: row?.brief,
		level: row?.level,
		floor: Number(row?.floor_gbp),
		locations: row?.target_places,
		stack: row?.stack,
		topics: JSON.parse(row?.probe_topics ?? "null"),
	}).toEqual({
		brief: "Staff infra roles at AI labs and trading firms.",
		level: "principal",
		floor: 310_000,
		locations: ["city:2643743", "city:2657896"],
		stack: ["Rust", "Kubernetes"],
		topics: {
			ticked: ["pay_band", "level", "location", "reports_to", "visa"],
			own: ["whether the team works in Rust"],
		},
	});
	expect(await interviewStates(sub)).toEqual(["saved"]);
	expect(errors).toEqual([]);
});

test("interview.needs-llm: without an LLM Key the Setup Interview is not offered", async ({
	browser,
}) => {
	const sub = await onboardUser("iv-nokey@example.com", { llm: "none" });
	const page = await signedInPage(
		browser,
		"iv-nokey@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await expect(page.getByTestId("interview-needs-llm")).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Start Setup Interview" }),
	).toHaveCount(0);
	expect(await interviewStates(sub)).toEqual([]);
	expect(errors).toEqual([]);
});

test("interview.resume: reload mid-round resumes the same interview", async ({
	browser,
}) => {
	const sub = await onboardUser("iv-resume@example.com", { llm: "own" });
	const page = await signedInPage(
		browser,
		"iv-resume@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Start Setup Interview" }).click();
	await expectRound(page, 1);
	await page.reload();
	await expectRound(page, 1);
	// The model's two cards and the Probe Topics card.
	await expect(page.getByTestId("question-card")).toHaveCount(3);
	await page.getByRole("button", { name: "Answer" }).click();
	await expectRound(page, 2);
	await page.reload();
	await expectRound(page, 2);
	expect(await interviewStates(sub)).toEqual(["asking"]);
	expect(errors).toEqual([]);
});

test("interview.resume: a round still thinking shows as thinking after a reload", async ({
	browser,
}) => {
	const sub = await onboardUser("iv-thinking@example.com", { llm: "own" });
	// A round in flight: the row is thinking and the worker has not answered.
	await call("/sql", {
		query:
			"insert into setup_interviews (user_sub, state) values ($1, 'thinking')",
		params: [sub],
	});
	const page = await signedInPage(
		browser,
		"iv-thinking@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await expect(page.getByTestId("interview-thinking")).toBeVisible();
	await page.reload();
	await expect(page.getByTestId("interview-thinking")).toBeVisible();
	await expect(page.getByTestId("interview")).toContainText(
		"Round 1 of at most 5",
	);
	expect(errors).toEqual([]);
});

test("interview.rounds: a failed round shows the error; Retry runs it again", async ({
	browser,
}) => {
	const sub = await onboardUser("iv-retry@example.com", { llm: "own" });
	await call("/fake/llm-script", {
		errors: [
			{
				class: "transient",
				status: 503,
				message: "Service Unavailable",
				sub,
				purpose: "interview",
			},
		],
	});
	const page = await signedInPage(
		browser,
		"iv-retry@example.com",
		"/settings/brief",
	);
	const errors = collectErrors(page);
	await page.getByRole("button", { name: "Start Setup Interview" }).click();
	await expect(page.getByTestId("interview-failed")).toContainText(
		"Service Unavailable",
		{ timeout: 20_000 },
	);
	await page.getByRole("button", { name: "Retry" }).click();
	await expectRound(page, 1);
	await page.getByRole("button", { name: "Abandon" }).click();
	await expect(page.getByTestId("interview-start")).toBeVisible();
	expect(await interviewStates(sub)).toEqual(["abandoned"]);
	expect(errors).toEqual([]);
});
