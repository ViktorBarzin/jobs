/**
 * The worker on a real Postgres (TEST_DATABASE_URL): it creates every queue
 * of contracts/jobs.md with its policy and no retries, sets every schedule
 * with its time zone, works jobs, and a handler that throws fails only its
 * own job. An invalid payload fails without a retry.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFile } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";

import { apiRateCounts, oauthStates } from "../db/schema.server";
import { externals } from "../externals/index.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import { QUEUE_NAMES, QUEUES, type QueueName } from "./queues.server";
import { createHandlers, createSeams } from "./registry.server";
import { SCHEDULES } from "./schedules.server";
import { bossSender } from "./send.server";
import type { Handlers } from "./types";
import { bossOptions, drizzlePoolMax, startWorker } from "./worker.server";

let database: TestDb;
let boss: PgBoss;
let stateDir: string;

beforeAll(async () => {
	if (!testAdminUrl) return;
	stateDir = mkdtempSync(join(tmpdir(), "jobs-worker-"));
	process.env.FAKE_EXTERNALS = "fixtures";
	process.env.FAKE_STATE_DIR = stateDir;
	database = await createTestDb("worker_test");
	boss = new PgBoss(bossOptions({ url: database.url, passwordFile: null }));
	boss.on("error", () => {});
	await boss.start();
	const handlers: Handlers<QueueName> = {
		...createHandlers(),
		// A handler that throws, beside one that works.
		"mailbox.poll": async () => {
			throw new Error("mailbox.poll broke");
		},
		"fx.refresh": async () => {},
	};
	const outside = externals(database.db);
	await startWorker(
		boss,
		{
			db: database.db,
			send: bossSender(async () => boss),
			externals: outside,
			...createSeams(),
			clock: outside.clock,
		},
		handlers,
	);
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await boss?.stop({ graceful: false });
	await database?.drop();
	rmSync(stateDir, { recursive: true, force: true });
	delete process.env.FAKE_EXTERNALS;
	delete process.env.FAKE_STATE_DIR;
});

async function settled(name: QueueName, id: string): Promise<string> {
	const deadline = Date.now() + 15_000;
	for (;;) {
		const [job] = await boss.findJobs(name, { where: { id } });
		if (job && (job.state === "completed" || job.state === "failed"))
			return job.state;
		if (Date.now() > deadline)
			throw new Error(`${name} job ${id} did not settle`);
		await Bun.sleep(100);
	}
}

describe.skipIf(!testAdminUrl)("the worker", () => {
	test("holds JOB_POOL_MAX connections: one for pg-boss, the rest for Drizzle", () => {
		expect(
			bossOptions({ url: "postgres://x@h/db", passwordFile: null }).max,
		).toBe(1);
		expect(drizzlePoolMax(3)).toBe(2);
	});

	test("pg-boss re-reads the password file when the URL has no password", async () => {
		const url = new URL(database.url);
		const password = decodeURIComponent(url.password);
		url.password = "";
		const file = join(stateDir, "pgpass");
		await new Promise<void>((resolve, reject) =>
			writeFile(file, `${password}\n`, { mode: 0o600 }, (err) =>
				err ? reject(err) : resolve(),
			),
		);
		const filed = new PgBoss(
			bossOptions({ url: url.toString(), passwordFile: file }),
		);
		try {
			await filed.start();
			expect(await filed.getQueues()).toBeArray();
		} finally {
			await filed.stop({ graceful: false });
		}
	});

	test("creates every queue with its policy and no retries", async () => {
		const queues = await boss.getQueues();
		for (const name of QUEUE_NAMES) {
			const queue = queues.find((q) => q.name === name);
			expect(queue?.policy).toBe(QUEUES[name].policy);
			expect(queue?.retryLimit).toBe(0);
		}
		expect(QUEUE_NAMES).toHaveLength(22);
	});

	test("sets every schedule with its time zone", async () => {
		const schedules = await boss.getSchedules();
		expect(schedules.map((s) => [s.name, s.cron, s.timezone]).sort()).toEqual(
			SCHEDULES.map((s) => [s.queue, s.cron, s.tz]).sort(),
		);
		expect(schedules.find((s) => s.name === "digest.run")?.timezone).toBe(
			"Europe/London",
		);
	});

	test("jobs.place-match: starting sends one roles.match-places, so the backfill runs right after a deploy, not at the next schedule", async () => {
		// At least one: the */10 schedule may have sent another meanwhile.
		expect(
			(await boss.findJobs("roles.match-places")).length,
		).toBeGreaterThanOrEqual(1);
	});

	test("a handler that throws fails only its own job", async () => {
		const send = bossSender(async () => boss);
		const broken = await send.send("mailbox.poll", {
			mailboxId: "6a1f0c62-1c5e-4a8e-9a43-1f2b3c4d5e6f",
		});
		const working = await send.send("fx.refresh", {});
		if (!broken || !working) throw new Error("jobs not sent");
		expect(await settled("mailbox.poll", broken)).toBe("failed");
		expect(await settled("fx.refresh", working)).toBe("completed");
		const [failed] = await boss.findJobs("mailbox.poll", {
			where: { id: broken },
		});
		expect(JSON.stringify(failed?.output)).toContain("mailbox.poll broke");
	});

	test("an invalid payload fails without a retry", async () => {
		const id = await boss.send("draft.send", { draftId: "not-a-uuid" });
		if (!id) throw new Error("job not sent");
		expect(await settled("draft.send", id)).toBe("failed");
		const [job] = await boss.findJobs("draft.send", { where: { id } });
		expect(job?.retryCount).toBe(0);
		expect(JSON.stringify(job?.output)).toContain("invalid payload");
	});

	test("the typed sender keys exclusive queues and refuses a bad payload before sending", async () => {
		const send = bossSender(async () => boss);
		const mailboxId = "0d9b7f0e-2a4c-4f3b-8d1e-5c6a7b8c9d0e";
		await send.send("history.scan", { mailboxId });
		const [job] = await boss.findJobs("history.scan", { key: mailboxId });
		expect(job?.singletonKey).toBe(mailboxId);
		await expect(
			send.send("digest.send", { userSub: "u", day: "26 Dec" }),
		).rejects.toThrow("invalid payload");
	});

	test("history.comp-points-only: a thread's second message queues its own thread.process while the first is still waiting", async () => {
		const send = bossSender(async () => boss);
		// Not before an hour from now, so both jobs stay `created` here.
		const later = { startAfter: new Date(Date.now() + 60 * 60 * 1000) };
		const threadId = "5b0c6a1e-7d2f-4e8a-9b3c-1d2e3f4a5b6c";
		const first = {
			threadId,
			messageId: "6c1d7b2f-8e3a-4f9b-8c4d-2e3f4a5b6c7d",
		};
		const second = {
			threadId,
			messageId: "7d2e8c3a-9f4b-4a0c-9d5e-3f4a5b6c7d8e",
		};
		expect(await send.send("thread.process", first, later)).not.toBeNull();
		expect(await send.send("thread.process", second, later)).not.toBeNull();
		expect(await send.send("thread.process", first, later)).toBeNull();
		const jobs = await boss.findJobs<{ messageId: string }>("thread.process", {
			data: { threadId },
		});
		expect(jobs.map((j) => j.data.messageId).sort()).toEqual(
			[first.messageId, second.messageId].sort(),
		);
	});

	test("a job sent inside a transaction exists only if it commits", async () => {
		const send = bossSender(async () => boss);
		const draftId = "1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6a7b";
		await database.db
			.transaction(async (tx) => {
				await send.send("draft.send", { draftId }, { tx });
				throw new Error("roll back");
			})
			.catch(() => {});
		expect(await boss.findJobs("draft.send", { key: draftId })).toEqual([]);
		await database.db.transaction(async (tx) => {
			await send.send("draft.send", { draftId }, { tx });
		});
		expect(await boss.findJobs("draft.send", { key: draftId })).toHaveLength(1);
	});

	test("draft.auto-probe: a job held from Fri 18:30 to Mon 08:00 (about 62 hours) stays created and is kept past its start", async () => {
		const send = bossSender(async () => boss);
		const draftId = "2f3e4d5c-6b7a-4891-8a2b-3c4d5e6f7a8b";
		const startAfter = new Date(Date.now() + 61.5 * 60 * 60 * 1000);
		const id = await send.send("draft.auto-probe", { draftId }, { startAfter });
		if (!id) throw new Error("job not sent");
		// One per Draft: a second schedule of the same Draft is refused.
		expect(
			await send.send("draft.auto-probe", { draftId }, { startAfter }),
		).toBeNull();
		const [job] = await boss.findJobs("draft.auto-probe", { where: { id } });
		expect(job?.state).toBe("created");
		expect(job?.singletonKey).toBe(draftId);
		expect(job?.retryLimit).toBe(0);
		expect(job?.startAfter.getTime()).toBe(startAfter.getTime());
		// pg-boss deletes a created job at keep_until: start_after plus the
		// queue's retention (14 days by default), so the wait is safe.
		expect(
			(job?.keepUntil.getTime() ?? 0) - startAfter.getTime(),
		).toBeGreaterThanOrEqual(13 * 24 * 60 * 60 * 1000);
	});

	test("maintenance.sweep deletes expired oauth states", async () => {
		await database.db.insert(oauthStates).values([
			{
				state: "old",
				userSub: "u",
				codeVerifier: "v",
				historyMonths: 3,
				expiresAt: new Date(Date.now() - 60_000),
			},
			{
				state: "live",
				userSub: "u",
				codeVerifier: "v",
				historyMonths: 3,
				expiresAt: new Date(Date.now() + 600_000),
			},
		]);
		const id = await bossSender(async () => boss).send("maintenance.sweep", {});
		if (!id) throw new Error("job not sent");
		expect(await settled("maintenance.sweep", id)).toBe("completed");
		const left = await database.db
			.select({ state: oauthStates.state })
			.from(oauthStates)
			.where(eq(oauthStates.userSub, "u"));
		expect(left).toEqual([{ state: "live" }]);
	});

	test("maintenance.sweep deletes API rate counts over an hour old", async () => {
		const now = Date.now();
		await database.db.insert(apiRateCounts).values([
			{ bucket: "key:old", minute: new Date(now - 61 * 60_000), count: 5 },
			{ bucket: "key:recent", minute: new Date(now - 59 * 60_000), count: 5 },
		]);
		const id = await bossSender(async () => boss).send("maintenance.sweep", {});
		if (!id) throw new Error("job not sent");
		expect(await settled("maintenance.sweep", id)).toBe("completed");
		const left = await database.db
			.select({ bucket: apiRateCounts.bucket })
			.from(apiRateCounts);
		expect(left).toEqual([{ bucket: "key:recent" }]);
	});
});
