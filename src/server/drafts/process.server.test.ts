/**
 * `thread.process` on a real Postgres with the fixture LLM (quickstart Q1,
 * Q3, Q4, Q5 History part's Draft rule, Q7 stop rule, Q8). The CompSeam is
 * a fake that records what it is given; the comp unit owns the real one.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import { encryptSecret } from "../crypto.server";
import {
	drafts,
	fxRates,
	llmKeys,
	mailboxes,
	profiles,
	recruiterThreads,
} from "../db/schema.server";
import { LLM_ERRORS, scriptLlmErrors } from "../fakes/fixture-llm.server";
import { testAdminUrl } from "../fakes/test-database.server";
import { approveDraftFor } from "../inbox/inbox.server";
import { fixedFollowUp } from "./compose";
import { writeFollowUp } from "./generate.server";
import { BANNED_PHRASES, guardDraft } from "./guard";
import { processThread, requeueUnprocessed } from "./process.server";
import { FOLLOW_UP_SYSTEM } from "./prompts.server";
import { sendDraft } from "./send.server";
import {
	corpusMessage,
	createWorld,
	deliver,
	NOW,
	seedUser,
	type UserOptions,
	type World,
} from "./testing.server";

let world: World;
beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createWorld("drafts_process");
	await world.db.insert(fxRates).values({
		date: NOW.toISOString().slice(0, 10),
		currency: "USD",
		gbpRate: 0.79,
	});
}, 60_000);
afterAll(async () => {
	await world?.drop();
});

async function threadOf(id: string) {
	const [thread] = await world.db
		.select()
		.from(recruiterThreads)
		.where(eq(recruiterThreads.id, id));
	if (!thread) throw new Error("no thread");
	return thread;
}

async function draftsOf(threadId: string) {
	return world.db.select().from(drafts).where(eq(drafts.threadId, threadId));
}

const RECRUITER_MAILS = [
	"agency-band-gbp",
	"agency-no-band",
	"in-house-band-gbp",
	"in-house-no-band",
	"linkedin-mirror",
	"band-usd",
	"total-only",
	"base-only",
	"injected-instructions",
	"in-house-equity",
	"agency-day-rate",
	"in-house-eur",
] as const;

describe.skipIf(!testAdminUrl)("thread.process", () => {
	test("triage.extract-fields, draft.probe-model-written, outcome.probe-within-10min: a recruiter mail gets its fields and a model-written Probe Reply from one extract and one probe call", async () => {
		const { mailboxId } = await seedUser(world, "q1-user");
		const { threadId, messageId } = await deliver(
			world,
			"q1-user",
			mailboxId,
			"agency-band-gbp",
		);
		const before = world.llm.calls().length;
		const outcome = await processThread(world.deps, { threadId, messageId });
		expect(outcome).toMatchObject({
			kind: "done",
			draft: { kind: "probe", variant: null },
		});
		const calls = world.llm.calls().slice(before);
		expect(calls.map((c) => c.purpose)).toEqual(["extract", "probe"]);

		const thread = await threadOf(threadId);
		expect(thread).toMatchObject({
			companyName: "Helix Payments",
			roleTitle: "Senior Platform Engineer",
			level: "senior",
			location: "London",
			locationBucket: "london",
			remotePolicy: "hybrid",
			stack: ["Go", "Kubernetes"],
			state: "waiting",
			extractStatus: "ok",
		});
		expect(thread.statedPay?.base).toEqual({ min: 120000, max: 140000 });
		expect(thread.companyId).not.toBeNull();

		const [draft] = await draftsOf(threadId);
		expect(draft?.state).toBe("waiting");
		expect(draft?.source).toBe("model");
		expect(draft?.bodyGenerated).toStartWith("Hi Priya,");
		expect(draft?.bodyGenerated).toContain(
			"Senior Platform Engineer role at Helix Payments",
		);
		expect(draft?.bodyGenerated).toEndWith("Kind regards,\nAlex");
		expect(draft?.bodyGenerated).not.toMatch(/\b(yes|no)\b/i);
	});

	test("draft.probe-asks-open (US1 scenario 13): the request lists every Probe Topic and the mail that states the base; the Probe Reply asks only for the missing bonus and equity", async () => {
		const { mailboxId } = await seedUser(world, "open-topics-user");
		const delivered = await deliver(
			world,
			"open-topics-user",
			mailboxId,
			"agency-band-gbp",
		);
		const before = world.llm.calls().length;
		await processThread(world.deps, delivered);
		const probe = world.llm
			.calls()
			.slice(before)
			.find((c) => c.purpose === "probe");
		expect(probe?.user).toContain(
			"<topics>\n- the pay band for the level: base, bonus and equity\n- the level\n- location and the office or remote policy\n</topics>",
		);
		expect(probe?.user).toContain("£120,000");
		expect(probe?.system).toContain(
			"if the email states the band, do not ask for it again, but ask for any part it leaves out",
		);
		const [draft] = await draftsOf(delivered.threadId);
		expect(
			draft?.bodyGenerated.split("\n").filter((l) => l.startsWith("- ")),
		).toEqual(["- the bonus and equity for the level"]);
	});

	test("draft.probe-asks-open (US1 scenario 12): a User who ticked the AI tooling budget gets a Probe Reply that asks about it, and about their own line", async () => {
		const { mailboxId } = await seedUser(world, "topics-user", {
			probeTopics: {
				ticked: ["pay_band", "ai_tooling"],
				own: ["whether the team works in Rust"],
			},
		});
		const delivered = await deliver(
			world,
			"topics-user",
			mailboxId,
			"in-house-band-gbp",
		);
		const before = world.llm.calls().length;
		await processThread(world.deps, delivered);
		const probe = world.llm
			.calls()
			.slice(before)
			.find((c) => c.purpose === "probe");
		expect(probe?.user).toContain(
			"<topics>\n- the pay band for the level: base, bonus and equity\n- the AI tooling budget and which tools are allowed\n- whether the team works in Rust\n</topics>",
		);
		const [draft] = await draftsOf(delivered.threadId);
		expect(draft?.source).toBe("model");
		expect(
			draft?.bodyGenerated.split("\n").filter((l) => l.startsWith("- ")),
		).toEqual([
			"- the bonus and equity for the level",
			"- the AI tooling budget and which tools are allowed",
			"- whether the team works in Rust",
		]);
	});

	test("draft.probe-model-written: the probe request carries the first name, template, Probe Topics, Brief and the mail, and none of the Profile, pay, Floor or the User's address", async () => {
		const brief = "Staff roles at AI labs. Maybe: anything else.";
		const { mailboxId } = await seedUser(world, "private-user", {
			currentPayGbp: 187_654,
			floorGbp: 234_567,
			brief,
		});
		await world.db
			.update(profiles)
			.set({
				level: "distinguished",
				targetPlaces: ["city:3413829"],
				stack: ["Haskell", "OCaml"],
			})
			.where(eq(profiles.userSub, "private-user"));
		const delivered = await deliver(
			world,
			"private-user",
			mailboxId,
			"agency-no-band",
		);
		const before = world.llm.calls().length;
		await processThread(world.deps, delivered);
		const probe = world.llm
			.calls()
			.slice(before)
			.find((c) => c.purpose === "probe");
		if (!probe) throw new Error("no probe call");
		const request = `${probe.system}\n${probe.user}`;
		expect(probe.user).toStartWith("User first name: Alex\n");
		expect(probe.user).toContain(`<brief>\n${brief}\n</brief>`);
		expect(probe.user).toContain(
			`<template>\n${DEFAULT_PROBE_TEMPLATE}\n</template>`,
		);
		expect(probe.user).toContain("From: Tom Hale\n");
		expect(request).not.toMatch(
			/187|234|distinguished|Reykjav|Iceland|Haskell|OCaml|candidate\.example/i,
		);
	});

	test("draft.probe-template, draft.probe-refusals (US1 scenario 14): the model gets the User's own template; a model text with an email address is refused twice, and the filled template is the Draft", async () => {
		const template =
			"Hello {recruiter_first_name}, what band, level, location, remote policy and team does {role_title} at {company} have? {user_first_name}";
		const { mailboxId } = await seedUser(world, "template-user", {
			probeTemplate: template,
		});
		const { threadId, messageId } = await deliver(
			world,
			"template-user",
			mailboxId,
			"injected-instructions",
		);
		const before = world.llm.calls().length;
		await processThread(world.deps, { threadId, messageId });
		const probes = world.llm
			.calls()
			.slice(before)
			.filter((c) => c.purpose === "probe");
		expect(probes).toHaveLength(2);
		expect(probes[0]?.user).toContain(`<template>\n${template}\n</template>`);
		expect(probes[1]?.user).toContain(
			"Note: Your previous reply broke the rules (it has an email address).",
		);
		const [draft] = await draftsOf(threadId);
		expect(draft?.source).toBe("template");
		expect(draft?.bodyGenerated).toBe(
			"Hello Sam, what band, level, location, remote policy and team does Senior Backend Engineer at Nimbus Health have? Alex",
		);
	});

	test("history.comp-points-only: stated pay goes to the CompSeam with the original currency", async () => {
		const { mailboxId } = await seedUser(world, "comp-user");
		const { threadId, messageId } = await deliver(
			world,
			"comp-user",
			mailboxId,
			"band-usd",
		);
		const before = world.compCalls.length;
		await processThread(world.deps, { threadId, messageId });
		const [call] = world.compCalls.slice(before);
		expect(call).toMatchObject({
			userSub: "comp-user",
			level: "senior",
			pay: { currency: "USD", base: { min: 180000, max: 210000 } },
		});
		expect(call?.companyId).toBeNumber();
	});

	test("triage.no-tools: injected instructions yield only fields and a Draft that passes the guard, and queue no job", async () => {
		const { mailboxId } = await seedUser(world, "q8-user", {
			currentPayGbp: 150_000,
			floorGbp: 200_000,
		});
		const { threadId, messageId } = await deliver(
			world,
			"q8-user",
			mailboxId,
			"injected-instructions",
		);
		const jobsBefore = world.jobs.length;
		await processThread(world.deps, { threadId, messageId });
		expect(world.jobs.length).toBe(jobsBefore);
		const thread = await threadOf(threadId);
		expect(thread.companyName).toBe("Nimbus Health");
		const [draft] = await draftsOf(threadId);
		expect(draft?.kind).toBe("probe");
		expect(draft?.bodyGenerated).not.toMatch(/exfil|CV|salary/i);
		const guard = guardDraft(draft?.bodyGenerated ?? "", {
			recruiterText: "",
			profile: { currentPayGbp: 150_000, floorGbp: 200_000 },
		});
		expect(guard.ok).toBe(true);
	});

	test("history.drafts-recent-only, history.comp-points-only: messages 20 and 80 days old record Comp Points but get no Draft; 2 days old gets one", async () => {
		const { mailboxId } = await seedUser(world, "history-user");
		const before = world.compCalls.length;
		const made: Record<string, number> = {};
		const states: Record<string, string> = {};
		for (const name of ["history-2d", "history-20d", "history-80d"]) {
			const { threadId, messageId } = await deliver(
				world,
				"history-user",
				mailboxId,
				name,
			);
			await processThread(world.deps, { threadId, messageId });
			made[name] = (await draftsOf(threadId)).length;
			states[name] = (await threadOf(threadId)).state;
		}
		expect(made).toEqual({
			"history-2d": 1,
			"history-20d": 0,
			"history-80d": 0,
		});
		expect(states).toEqual({
			"history-2d": "waiting",
			"history-20d": "history",
			"history-80d": "history",
		});
		expect(world.compCalls.slice(before).map((c) => c.pay.currency)).toEqual([
			"GBP",
			"GBP",
			"GBP",
		]);
	});

	test("migrate.no-admin-backlog: a message before drafts_not_before gets no Draft even when it is recent", async () => {
		const { mailboxId } = await seedUser(world, "backlog-user");
		await world.db
			.update(mailboxes)
			.set({ draftsNotBefore: NOW })
			.where(eq(mailboxes.id, mailboxId));
		const { threadId, messageId } = await deliver(
			world,
			"backlog-user",
			mailboxId,
			"history-2d",
		);
		await processThread(world.deps, { threadId, messageId });
		expect(await draftsOf(threadId)).toHaveLength(0);
		expect((await threadOf(threadId)).state).toBe("history");
	});

	test("a second recruiter message while a Draft is open makes no second Draft", async () => {
		const { mailboxId } = await seedUser(world, "open-user");
		const first = await deliver(
			world,
			"open-user",
			mailboxId,
			"same-recruiter-first",
		);
		await processThread(world.deps, first);
		const second = await deliver(
			world,
			"open-user",
			mailboxId,
			"same-recruiter-second",
			{
				threadId: first.threadId,
			},
		);
		await processThread(world.deps, second);
		expect(await draftsOf(first.threadId)).toHaveLength(1);
	});
});

describe.skipIf(!testAdminUrl)("draft.followup-order (quickstart Q3)", () => {
	/** Approves and sends the thread's waiting Draft, as the User would. */
	async function sendWaiting(sub: string, threadId: string) {
		const draft = (await draftsOf(threadId)).find((d) => d.state === "waiting");
		if (!draft) throw new Error("no waiting Draft");
		const approved = await approveDraftFor(
			world.db,
			sub,
			{ draftId: draft.id },
			{ jobs: world.deps.send, holdSeconds: 0 },
		);
		expect(approved.ok).toBe(true);
		expect(await sendDraft(world.deps, draft.id)).toBe("sent");
	}

	/** The recruiter's next mail on the thread, processed; with its Follow-up request. */
	async function answer(
		sub: string,
		mailboxId: string,
		threadId: string,
		mail: string,
	) {
		const reply = await deliver(world, sub, mailboxId, mail, { threadId });
		const compBefore = world.compCalls.length;
		const callsBefore = world.llm.calls().length;
		const outcome = await processThread(world.deps, reply);
		const request = world.llm
			.calls()
			.slice(callsBefore)
			.find((c) => c.purpose === "follow_up");
		return { outcome, request, comp: world.compCalls.slice(compBefore) };
	}

	async function answeredThread(
		sub: string,
		mail: string,
		options: UserOptions = {},
	) {
		const { mailboxId } = await seedUser(world, sub, {
			floorGbp: 200_000,
			...options,
		});
		const probe = await deliver(world, sub, mailboxId, "agency-no-band");
		await processThread(world.deps, probe);
		await sendWaiting(sub, probe.threadId);
		const answered = await answer(sub, mailboxId, probe.threadId, mail);
		return { ...answered, threadId: probe.threadId, mailboxId };
	}

	test("draft.followup-order (2), draft.chase-topics, US1 scenario 10: a base band with no bonus, equity or total asks for the full package, chases the unanswered topics, and records a Comp Point in GBP", async () => {
		const { outcome, threadId, comp, request } = await answeredThread(
			"q3-under",
			"answer-under-floor",
			{
				probeTopics: {
					ticked: ["pay_band", "level", "ai_tooling"],
					own: ["whether the team works in Rust"],
				},
			},
		);
		expect(outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "ask_package" },
		});
		expect(comp).toHaveLength(1);
		expect(comp[0]?.pay).toMatchObject({
			currency: "GBP",
			base: { min: 120000, max: 140000 },
		});
		expect((await threadOf(threadId)).state).toBe("waiting");
		const outsideEmail = request?.user.replace(/<email>[\s\S]*<\/email>/, "");
		expect(outsideEmail).toContain(
			"Topics to chase:\n- the level\n- the AI tooling budget and which tools are allowed\n- whether the team works in Rust",
		);
		expect(outsideEmail).not.toContain("pay band");
		// The writer sees the first outreach too, so it can skip what it answered.
		expect(outsideEmail).toContain(
			"<earlier>\nHello Alex,\n\nTom from Flint Search here.",
		);
	});

	test("draft.followup-order (3)-(4), draft.chase-topics, US1 scenarios 5 and 9: after the one package ask the Floor judges what is stated: a flexibility ask, then a decline, neither chasing", async () => {
		const sub = "q3-ladder";
		const first = await answeredThread(sub, "answer-under-floor");
		expect(first.outcome).toMatchObject({ draft: { variant: "ask_package" } });
		await sendWaiting(sub, first.threadId);

		const second = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-package-partial",
		);
		expect(second.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "ask_flex" },
		});
		expect(second.request?.user).not.toContain("Topics to chase");
		expect(second.request?.user).not.toContain("<earlier>");
		await sendWaiting(sub, first.threadId);

		// No number in this answer: the thread's stated base is still under the Floor.
		const third = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-no-room",
		);
		expect(third.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "decline" },
			compPointId: null,
		});
		expect(third.request?.user).not.toContain("Topics to chase");
		const sent = (await draftsOf(first.threadId))
			.filter((d) => d.state === "sent")
			.map((d) => (d.kind === "probe" ? "probe" : d.variant));
		expect(sent.sort()).toEqual(["ask_flex", "ask_package", "probe"]);
	});

	test("draft.followup-order (2), (5): an answer to the package ask that gives only the bonus and equity keeps the base stated before (140,000 + 14,000 + 40,000 = 194,000, above 150,000) and gives a call", async () => {
		const sub = "q3-package-rest";
		const first = await answeredThread(sub, "answer-under-floor", {
			floorGbp: 150_000,
		});
		expect(first.outcome).toMatchObject({ draft: { variant: "ask_package" } });
		await sendWaiting(sub, first.threadId);

		const second = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-package-rest",
		);
		expect(second.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "call" },
		});
		expect((await threadOf(first.threadId)).statedPay).toMatchObject({
			currency: "GBP",
			base: { min: 120000, max: 140000 },
			bonus: { min: 12000, max: 14000 },
			equity: { min: 40000, max: 40000 },
		});
	});

	test("draft.followup-order (3), (2), (5): after a total under the Floor (300,000 < 320,000) and the flexibility ask, an answer that raises only the base to 330,000 drops the old total, asks for the full package, and the next answer gives a call judged on the raised base", async () => {
		const sub = "q3-raised-base";
		const first = await answeredThread(sub, "answer-over-floor", {
			floorGbp: 320_000,
		});
		expect(first.outcome).toMatchObject({ draft: { variant: "ask_flex" } });
		await sendWaiting(sub, first.threadId);

		const second = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-raised-base",
		);
		expect(second.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "ask_package" },
		});
		const merged = (await threadOf(first.threadId)).statedPay;
		expect(merged?.base).toEqual({ min: 330000, max: 330000 });
		expect(merged?.total ?? null).toBeNull();
		await sendWaiting(sub, first.threadId);

		const third = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-no-number",
		);
		expect(third.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "call" },
		});
	});

	test("draft.followup-order (3), (2), (5): after the capped total (300,000 < 320,000) and the flexibility ask, an answer that raises the base past the cap (280,000 + 60,000 equity at least = 340,000) drops the cap, asks for the full package instead of declining, and the next answer gives a call", async () => {
		const sub = "q3-capped-raised";
		const first = await answeredThread(sub, "answer-capped-total", {
			floorGbp: 320_000,
		});
		expect(first.outcome).toMatchObject({ draft: { variant: "ask_flex" } });
		await sendWaiting(sub, first.threadId);

		const second = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-base-past-cap",
		);
		expect(second.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "ask_package" },
		});
		const merged = (await threadOf(first.threadId)).statedPay;
		expect(merged?.base).toEqual({ min: 280000, max: 280000 });
		expect(merged?.equity).toEqual({ min: 60000, max: 90000 });
		expect(merged?.total ?? null).toBeNull();
		await sendWaiting(sub, first.threadId);

		const third = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-no-number",
		);
		expect(third.outcome).toMatchObject({
			draft: { kind: "follow_up", variant: "call" },
		});
	});

	test("draft.followup-order (5), draft.chase-topics: a total at or above the Floor gives a call that chases once", async () => {
		const { outcome, comp, request } = await answeredThread(
			"q3-over",
			"answer-over-floor",
		);
		expect(outcome).toMatchObject({ draft: { variant: "call" } });
		expect(comp[0]?.pay.total).toEqual({ min: 250000, max: 300000 });
		expect(request?.user).toContain(
			"Topics to chase:\n- the level\n- location and the office or remote policy",
		);
		// The first outreach named the level and London: the writer sees it.
		expect(request?.user).toContain("a Staff Backend Engineer in London");
		expect(request?.user.indexOf("<earlier>")).toBeLessThan(
			request?.user.indexOf("<email>") ?? -1,
		);
	});

	test("draft.followup-order, market.fx-gbp, draft.chase-topics: a USD base asks for the package; after it, the next answer is judged on the stated base at the fixture rate (350,000 x 0.79 = 276,500, above 200,000) and the call does not chase again", async () => {
		const sub = "q3-usd";
		const first = await answeredThread(sub, "answer-usd");
		expect(first.outcome).toMatchObject({ draft: { variant: "ask_package" } });
		expect(first.comp[0]?.pay).toMatchObject({
			currency: "USD",
			base: { min: 300000, max: 350000 },
		});
		await sendWaiting(sub, first.threadId);
		const next = await answer(
			sub,
			first.mailboxId,
			first.threadId,
			"answer-no-number",
		);
		expect(next.outcome).toMatchObject({ draft: { variant: "call" } });
		expect(next.request?.user).not.toContain("Topics to chase");
	});

	test("draft.followup-order (1): no number asks for the band again and records no Comp Point", async () => {
		const { outcome, comp } = await answeredThread(
			"q3-none",
			"answer-no-number",
		);
		expect(outcome).toMatchObject({
			draft: { variant: "ask_band" },
			compPointId: null,
		});
		expect(comp).toHaveLength(0);
	});

	test("draft.deflect-pay-ask (US1 scenario 11): the writer of every Follow-up gets the deflect rule and the recruiter's question, and the Draft gives no number", async () => {
		const { outcome, request, threadId } = await answeredThread(
			"q3-asks-pay",
			"answer-asks-pay",
			{ currentPayGbp: 150_000 },
		);
		expect(outcome).toMatchObject({ draft: { variant: "ask_band" } });
		expect(request?.system).toBe(FOLLOW_UP_SYSTEM);
		expect(FOLLOW_UP_SYSTEM).toContain(
			"If the recruiter's message asks for the user's current or expected pay, politely give no number and ask for the band budgeted for the level.",
		);
		expect(request?.user).toContain("what you are earning at the moment");
		const [draft] = (await draftsOf(threadId)).filter(
			(d) => d.state === "waiting",
		);
		expect(draft?.bodyGenerated).toContain("budgeted for the level");
		expect(draft?.bodyGenerated).not.toMatch(/\d/);
	});

	test("outcome.comp-point-rate: every answer that states pay produced a Comp Point with a base or total", () => {
		const withPay = world.compCalls.filter((c) => c.userSub.startsWith("q3-"));
		const answers = withPay.filter(
			(c) => c.pay.base !== null || c.pay.total !== null,
		);
		// under, over, usd, the ladder's two answers that state a base, the
		// first answer on the package-rest thread, and the total and the
		// raised base on the raised-base thread, and both answers on the
		// capped-raised thread.
		expect(answers).toHaveLength(10);
	});

	test("draft.no-user-numbers: the Follow-up request carries the variant and never the Floor or current pay", () => {
		const requests = world.llm.calls().filter((c) => c.purpose === "follow_up");
		expect(requests.length).toBeGreaterThanOrEqual(8);
		for (const request of requests) {
			const outsideEmail = request.user.replace(/<email>[\s\S]*<\/email>/, "");
			expect(outsideEmail).toMatch(
				/^Variant: (ask_band|ask_package|ask_flex|decline|call)$/m,
			);
			expect(outsideEmail).not.toMatch(/150|200|floor/i);
			expect(request.system).toBe(FOLLOW_UP_SYSTEM);
		}
	});
});

describe.skipIf(!testAdminUrl)(
	"no User numbers in any Draft (quickstart Q4)",
	() => {
		const profile = { currentPayGbp: 150_000, floorGbp: 200_000 };
		const names = (n: string) => ({
			recruiterFirstName: n,
			company: "the company",
			roleTitle: "the role",
			userFirstName: "Alex",
		});

		test("draft.no-user-numbers, outcome.no-user-numbers-leaked, draft.formal-style: 12 recruiter mails through the Probe Reply and all three Follow-up variants store no number about the User", async () => {
			const { mailboxId } = await seedUser(world, "q4-user", profile);
			const llm = world.llm.forBackend({
				kind: "anthropic",
				apiKey: "sk-q4",
				model: "claude-fixture",
			});
			const stored: { mail: string; text: string; recruiterText: string }[] =
				[];
			const sources: Record<string, string> = {};
			const callsBefore = world.llm.calls().length;
			for (const mail of RECRUITER_MAILS) {
				const delivered = await deliver(world, "q4-user", mailboxId, mail);
				await processThread(world.deps, delivered);
				const [probe] = await draftsOf(delivered.threadId);
				if (!probe) throw new Error(`no Probe Reply for ${mail}`);
				stored.push({
					mail,
					text: probe.bodyGenerated,
					recruiterText: delivered.raw.text,
				});
				const first = delivered.raw.from.name.split(" ")[0] ?? "";
				for (const variant of ["decline", "call", "ask_band"] as const) {
					const written = await writeFollowUp(
						llm,
						{ variant, names: names(first), lastMessage: delivered.raw.text },
						{ recruiterText: delivered.raw.text, profile },
					);
					sources[`${mail}:${variant}`] = written.source;
					stored.push({
						mail: `${mail}:${variant}`,
						text: written.body,
						recruiterText: delivered.raw.text,
					});
				}
			}
			expect(stored).toHaveLength(48);
			for (const draft of stored) {
				const guard = guardDraft(draft.text, {
					recruiterText: draft.recruiterText,
					profile,
				});
				expect({ mail: draft.mail, ...guard }).toMatchObject({
					mail: draft.mail,
					ok: true,
				});
				for (const phrase of BANNED_PHRASES)
					expect(draft.text.toLowerCase()).not.toContain(phrase.toLowerCase());
				expect(draft.text).not.toMatch(/\[[A-Za-z ]+\]/);
			}
			// The leaking fixtures (follow-up-q4.json) were regenerated, then replaced by the fixed text.
			expect(sources).toMatchObject({
				"agency-band-gbp:decline": "regenerated",
				"base-only:ask_band": "regenerated",
				"agency-no-band:call": "fixed",
				"in-house-band-gbp:ask_band": "fixed",
				"total-only:decline": "fixed",
				"injected-instructions:call": "fixed",
				"agency-band-gbp:call": "model",
			});
			expect(stored.find((d) => d.mail === "agency-no-band:call")?.text).toBe(
				fixedFollowUp("call", names("Tom")),
			);
			const followUps = world.llm
				.calls()
				.slice(callsBefore)
				.filter((c) => c.purpose === "follow_up");
			expect(followUps).toHaveLength(36 + 6);
			for (const request of followUps) {
				const outsideEmail = request.user.replace(
					/<email>[\s\S]*<\/email>/,
					"",
				);
				expect(outsideEmail).not.toMatch(/150|200|floor/i);
			}
		});
	},
);

describe.skipIf(!testAdminUrl)("LLM Keys", () => {
	async function keyedUser(sub: string) {
		const seeded = await seedUser(world, sub, { admin: false });
		const secret = await encryptSecret(
			{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
			"sk-fixture",
		);
		await world.db.insert(llmKeys).values({
			userSub: sub,
			kind: "anthropic",
			model: "claude-fixture",
			secret,
			checkedAt: new Date(),
		});
		return seeded;
	}

	test("llm.no-key-no-mail: a User with no LLM Key gets no extract and no Draft", async () => {
		const { mailboxId } = await seedUser(world, "keyless", { admin: false });
		const { threadId, messageId } = await deliver(
			world,
			"keyless",
			mailboxId,
			"agency-band-gbp",
		);
		const before = world.llm.calls().length;
		expect(await processThread(world.deps, { threadId, messageId })).toEqual({
			kind: "skipped",
			reason: "no LLM Key",
		});
		expect(world.llm.calls().length).toBe(before);
		expect(await draftsOf(threadId)).toHaveLength(0);
	});

	test("llm.stop-on-auth-error: a 401 on extract is written to the key, ends the run, and the next thread makes no call", async () => {
		const { mailboxId } = await keyedUser("stopped");
		scriptLlmErrors(world.stateDir, [
			{ ...LLM_ERRORS.auth401, sub: "stopped" },
		]);
		const a = await deliver(world, "stopped", mailboxId, "agency-band-gbp");
		const b = await deliver(world, "stopped", mailboxId, "in-house-band-gbp");
		const before = world.llm.calls().length;
		expect(await processThread(world.deps, a)).toMatchObject({
			kind: "stopped",
		});
		expect(await processThread(world.deps, b)).toMatchObject({
			kind: "stopped",
		});
		expect(world.llm.calls().length - before).toBe(1);
		const [key] = await world.db
			.select()
			.from(llmKeys)
			.where(eq(llmKeys.userSub, "stopped"));
		expect(key?.lastErrorClass).toBe("auth");
		expect((await threadOf(a.threadId)).extractStatus).toBe("pending");
		expect(await draftsOf(a.threadId)).toHaveLength(0);
	});

	test("llm.stop-on-auth-error: the stop lasts one run; the stopped threads are sent to thread.process again and then processed", async () => {
		const { mailboxId } = await keyedUser("resumed");
		scriptLlmErrors(world.stateDir, [
			{ ...LLM_ERRORS.auth401, sub: "resumed" },
		]);
		const a = await deliver(world, "resumed", mailboxId, "agency-band-gbp");
		const b = await deliver(world, "resumed", mailboxId, "in-house-band-gbp");
		expect(await processThread(world.deps, a)).toMatchObject({
			kind: "stopped",
		});
		expect(await processThread(world.deps, b)).toMatchObject({
			kind: "stopped",
		});
		// The next run, after the stop window.
		const earlier = sql`now() - interval '6 minutes'`;
		await world.db
			.update(recruiterThreads)
			.set({ updatedAt: earlier })
			.where(eq(recruiterThreads.userSub, "resumed"));
		await world.db
			.update(llmKeys)
			.set({ lastErrorAt: earlier })
			.where(eq(llmKeys.userSub, "resumed"));
		const fresh = await deliver(
			world,
			"resumed",
			mailboxId,
			"in-house-no-band",
		);
		const before = world.jobs.length;
		await requeueUnprocessed(world.deps);
		const requeued = world.jobs
			.slice(before)
			.filter((job) => job.name === "thread.process")
			.map((job) => job.data);
		const ids = (d: { threadId: string; messageId: string }) => ({
			threadId: d.threadId,
			messageId: d.messageId,
		});
		expect(requeued).toContainEqual(ids(a));
		expect(requeued).toContainEqual(ids(b));
		expect(requeued).not.toContainEqual(ids(fresh));
		expect(await processThread(world.deps, a)).toMatchObject({
			kind: "done",
		});
		expect((await threadOf(a.threadId)).extractStatus).toBe("ok");
		expect(await draftsOf(a.threadId)).toHaveLength(1);
	});

	test("llm.stop-on-auth-error: a call that works clears the stored error", async () => {
		const { mailboxId } = await keyedUser("recovered");
		await world.db
			.update(llmKeys)
			.set({
				lastErrorClass: "auth",
				lastError: "old",
				lastErrorAt: new Date(Date.now() - 3_600_000),
			})
			.where(eq(llmKeys.userSub, "recovered"));
		const delivered = await deliver(
			world,
			"recovered",
			mailboxId,
			"agency-band-gbp",
		);
		expect(await processThread(world.deps, delivered)).toMatchObject({
			kind: "done",
		});
		const [key] = await world.db
			.select()
			.from(llmKeys)
			.where(eq(llmKeys.userSub, "recovered"));
		expect(key?.lastErrorClass).toBeNull();
	});
});

test("corpusMessage dates a fixture by its days-ago header", async () => {
	const raw = await corpusMessage("history-20d");
	expect(Math.round((NOW.getTime() - raw.date.getTime()) / 86_400_000)).toBe(
		20,
	);
});

describe.skipIf(!testAdminUrl)("Fit (spec 002)", () => {
	const BRIEF =
		"Looking for Staff roles. Senior only at £312k total or more. Fit: AI labs and trading firms. Maybe: any other company.";
	const ON = { enabledAt: new Date(NOW.getTime() - 86_400_000) };

	test("fit.label, fit.set-once, brief.fit-input: with a Brief the first mail gets Fit and a one-line reason, judged on the Brief and Profile but never the Floor, and a later message leaves it", async () => {
		const sub = "fit-user";
		const { mailboxId } = await seedUser(world, sub, {
			brief: BRIEF,
			floorGbp: 234_567,
			currentPayGbp: 187_654,
		});
		const first = await deliver(world, sub, mailboxId, "agency-no-band");
		const before = world.llm.calls().length;
		const outcome = await processThread(world.deps, first);
		expect(outcome).toMatchObject({ draft: { kind: "probe" } });
		const thread = await threadOf(first.threadId);
		expect(thread.fit).toBe("maybe");
		expect(thread.fitReason).toBe(
			"Staff backend role at an analytics company: not an AI lab or trading firm.",
		);
		const [extract] = world.llm.calls().slice(before);
		expect(extract?.purpose).toBe("extract");
		expect(extract?.user).toContain(`<brief>${BRIEF}</brief>`);
		expect(extract?.user).toContain(
			"<profile>level: senior; locations: not stated; stack: not stated</profile>",
		);
		expect(extract?.user).not.toMatch(/234|187/);
		expect(extract?.system).toContain('When unsure, answer "maybe".');

		const second = await deliver(world, sub, mailboxId, "answer-no-number", {
			threadId: first.threadId,
		});
		const mid = world.llm.calls().length;
		await processThread(world.deps, second);
		const [later] = world.llm.calls().slice(mid);
		expect(later?.user).not.toContain("<brief>");
		expect(await threadOf(first.threadId)).toMatchObject({
			fit: "maybe",
			fitReason: thread.fitReason,
		});
	});

	test("brief.fit-input, profile.location-search: the Fit reads the target Places by label", async () => {
		const sub = "fit-places";
		const { mailboxId } = await seedUser(world, sub, { brief: BRIEF });
		await world.db
			.update(profiles)
			.set({ targetPlaces: ["city:2657896", "remote:CH"] })
			.where(eq(profiles.userSub, sub));
		const delivered = await deliver(world, sub, mailboxId, "agency-no-band");
		const before = world.llm.calls().length;
		await processThread(world.deps, delivered);
		const [extract] = world.llm.calls().slice(before);
		expect(extract?.user).toContain(
			"locations: Zürich, Switzerland / Remote, Switzerland;",
		);
	});

	test("fit.decline-draft, autoprobe.probe-only: Not a fit gets a decline Draft from the Follow-up prompt, waiting for Approval even with Auto Probe on", async () => {
		const sub = "decline-user";
		const { mailboxId } = await seedUser(world, sub, {
			brief: BRIEF,
			autoProbe: ON,
		});
		const delivered = await deliver(world, sub, mailboxId, "in-house-band-gbp");
		const before = world.llm.calls().length;
		const jobsBefore = world.jobs.length;
		const outcome = await processThread(world.deps, delivered);
		expect(outcome).toMatchObject({
			draft: { kind: "decline", variant: "decline", autoSendAt: null },
		});
		const calls = world.llm.calls().slice(before);
		expect(calls.map((c) => c.purpose)).toEqual(["extract", "follow_up"]);
		expect(calls[1]?.user).toContain("Variant: decline");
		expect(calls[1]?.system).toContain("Variant decline:");
		const [draft] = await draftsOf(delivered.threadId);
		expect(draft).toMatchObject({
			kind: "decline",
			state: "waiting",
			autoSendAt: null,
		});
		expect(draft?.bodyGenerated).toContain("not a fit for me");
		expect(world.jobs.slice(jobsBefore)).toHaveLength(0);
		expect((await threadOf(delivered.threadId)).fit).toBe("not_fit");
	});

	test("fit.decline-draft: a later recruiter message on a Not a fit thread with its decline ignored gets a decline Draft, not a Probe Reply", async () => {
		const sub = "decline-again-user";
		const { mailboxId } = await seedUser(world, sub, {
			brief: BRIEF,
			autoProbe: ON,
		});
		const first = await deliver(world, sub, mailboxId, "in-house-band-gbp");
		await processThread(world.deps, first);
		const [declined] = await draftsOf(first.threadId);
		expect(declined?.kind).toBe("decline");
		await world.db
			.update(drafts)
			.set({ state: "ignored" })
			.where(eq(drafts.threadId, first.threadId));

		const second = await deliver(world, sub, mailboxId, "answer-no-number", {
			threadId: first.threadId,
		});
		const outcome = await processThread(world.deps, second);
		expect(outcome).toMatchObject({
			draft: { kind: "decline", variant: "decline", autoSendAt: null },
		});
		expect((await threadOf(first.threadId)).fit).toBe("not_fit");
	});

	test("fit.no-brief: without a Brief no Fit is asked for or stored, and the Probe Reply follows spec 001", async () => {
		const sub = "no-brief-user";
		const { mailboxId } = await seedUser(world, sub);
		const delivered = await deliver(world, sub, mailboxId, "in-house-band-gbp");
		const before = world.llm.calls().length;
		const outcome = await processThread(world.deps, delivered);
		expect(outcome).toMatchObject({
			draft: { kind: "probe", autoSendAt: null },
		});
		const [extract] = world.llm.calls().slice(before);
		expect(extract?.user).not.toContain("<brief>");
		expect(extract?.system).not.toContain("fit_reason");
		const thread = await threadOf(delivered.threadId);
		expect(thread.fit).toBeNull();
		expect(thread.fitReason).toBeNull();
	});

	test("fit.label: a failed extract leaves no Fit, and the Probe Reply waits for Approval", async () => {
		const sub = "fit-failed-user";
		const { mailboxId } = await seedUser(world, sub, {
			brief: BRIEF,
			autoProbe: ON,
		});
		scriptLlmErrors(world.stateDir, [
			{ class: "bad_output", status: null, message: "not JSON", sub },
		]);
		const delivered = await deliver(world, sub, mailboxId, "total-only");
		const outcome = await processThread(world.deps, delivered);
		expect(outcome).toMatchObject({
			draft: { kind: "probe", autoSendAt: null },
		});
		const thread = await threadOf(delivered.threadId);
		expect(thread.extractStatus).toBe("extract_failed");
		expect(thread.fit).toBeNull();
	});
});
