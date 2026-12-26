/**
 * The Digest on a real Postgres with the fixture noreply mailer and a fake
 * RolesSeam (quickstart Q11): one mail from noreply@ with the Draft and 10
 * of 12 Roles, nothing on a second run the same day, nothing with both
 * lists empty or the Digest off, and a mailbox in error mentioned once;
 * and the Auto Probes sent since the last Digest (spec 002 US5).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";

import { digestSends, mailboxes } from "../db/schema.server";
import { createFixtureClock } from "../fakes/clock.server";
import { createFixtureGoogle } from "../fakes/fixture-google.server";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import { createFixtureImap } from "../fakes/fixture-imap.server";
import { createFixtureLlm } from "../fakes/fixture-llm.server";
import { createFixtureNoreply } from "../fakes/fixture-noreply.server";
import { createFixtureSmtp } from "../fakes/fixture-smtp.server";
import { seedOnboarded, seedThread } from "../fakes/seed.server";
import {
	createTestDb,
	type TestDb,
	testAdminUrl,
} from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import type { RoleDigestItem, RolesSeam, WorkerDeps } from "../seams";
import { digestDay, fanOutDigest, sendDigest } from "./digest.server";
import { createDigestHandlers } from "./handlers.server";

let database: TestDb;
let client: Bun.SQL;
let stateDir: string;
let noreply: ReturnType<typeof createFixtureNoreply>;

const BASE = "https://jobs.example";
const NOW = new Date("2026-12-14T07:00:00Z");
const NEXT_DAY = new Date("2026-12-15T07:00:00Z");

function role(n: number): RoleDigestItem {
	return {
		id: n,
		company: `Company ${n}`,
		title: `Platform Engineer ${n}`,
		location: "London",
		level: "senior",
		pay: "£120k to £140k",
		applyUrl: `https://boards.example/${n}`,
		firstSeenAt: NOW,
	};
}

/** Roles per User; honours `limit` as the real seam does. */
const matching = new Map<string, RoleDigestItem[]>();
const rolesAsked: { sub: string; since: Date; limit: number }[] = [];
const rolesSeam: RolesSeam = {
	async newMatchingRoles(_db, sub, since, limit) {
		rolesAsked.push({ sub, since, limit });
		return (matching.get(sub) ?? []).slice(0, limit);
	},
};

/** A User who signed in: auth_user and auth_account rows, a Profile, privacy accepted. */
async function user(sub: string, email = `${sub}@example.com`) {
	await client`
		insert into auth_user (id, name, email, email_verified, created_at, updated_at)
		values (${`u-${sub}`}, ${sub}, ${email}, true, now(), now())`;
	await client`
		insert into auth_account (id, account_id, provider_id, user_id, created_at, updated_at)
		values (${`a-${sub}`}, ${sub}, 'authentik', ${`u-${sub}`}, now(), now())`;
	await seedOnboarded(client, sub, { llm: "own" });
	await client`update profiles set floor_gbp = 234567 where user_sub = ${sub}`;
}

function deps(now: Date) {
	return { db: database.db, roles: rolesSeam, noreply, now, baseUrl: BASE };
}

function mailsTo(address: string) {
	return noreply.sent().filter((m) => m.to === address);
}

beforeAll(async () => {
	if (!testAdminUrl) return;
	process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 0x32).toString("base64");
	stateDir = mkdtempSync(join(tmpdir(), "jobs-digest-"));
	database = await createTestDb("digest_test");
	client = new Bun.SQL(database.url, { max: 1 });
	noreply = createFixtureNoreply(stateDir);
}, 60_000);

afterAll(async () => {
	if (!testAdminUrl) return;
	await client?.close();
	await database?.drop();
	rmSync(stateDir, { recursive: true, force: true });
	delete process.env.APP_ENCRYPTION_KEY;
	delete process.env.PUBLIC_ORIGINS;
});

test("digestDay is the date in Europe/London", () => {
	expect(digestDay(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01");
	expect(digestDay(new Date("2026-12-31T23:30:00Z"))).toBe("2026-12-31");
});

describe.skipIf(!testAdminUrl)("the Digest", () => {
	test("digest.daily: 1 waiting Draft and 12 matching Roles give one mail with the Draft and 10 Roles", async () => {
		await user("dana");
		const { threadId } = await seedThread(client, "dana", { notify: false });
		matching.set(
			"dana",
			Array.from({ length: 12 }, (_, i) => role(i + 1)),
		);
		const day = digestDay(NOW);

		expect(await sendDigest(deps(NOW), "dana", day)).toBe("sent");
		const mails = mailsTo("dana@example.com");
		expect(mails).toHaveLength(1);
		const mail = mails[0];
		expect(mail?.subject).toBe("Jobs: 1 Draft waiting, 10 new Roles");
		expect(mail?.text).toContain("Probe Reply to Priya Shah");
		expect(mail?.text).toContain(`${BASE}/inbox/${threadId}`);
		expect(mail?.text.match(/^- Platform Engineer \d+ at/gm)).toHaveLength(10);
		expect(mail?.text).toContain(`${BASE}/roles?q=Company%201`);
		expect(mail?.text).not.toContain("Platform Engineer 11");
		expect(rolesAsked.at(-1)?.limit).toBe(10);
		const [row] = await database.db
			.select()
			.from(digestSends)
			.where(eq(digestSends.userSub, "dana"));
		expect(row).toMatchObject({ day, draftCount: 1, roleCount: 10 });
		expect(row?.sentAt).toEqual(NOW);
	});

	test("profile.floor-private: the Digest holds no Floor and no pay figure", () => {
		const [mail] = mailsTo("dana@example.com");
		expect(mail?.text).not.toContain("234");
		expect(mail?.text).not.toContain("£");
		expect(mail?.subject).not.toContain("£");
	});

	test("digest.sender: the Digest is sent from noreply@viktorbarzin.me", () => {
		const [mail] = mailsTo("dana@example.com");
		expect(mail?.from).toBe("Jobs <noreply@viktorbarzin.me>");
	});

	test("digest.daily: a second run the same day sends nothing", async () => {
		expect(await sendDigest(deps(NOW), "dana", digestDay(NOW))).toBe(
			"already_sent",
		);
		expect(mailsTo("dana@example.com")).toHaveLength(1);
	});

	test("digest.skip-empty: a User with neither list gets nothing and no row stays", async () => {
		await user("eve");
		const day = digestDay(NOW);
		expect(await sendDigest(deps(NOW), "eve", day)).toBe("empty");
		expect(mailsTo("eve@example.com")).toHaveLength(0);
		const rows = await database.db
			.select()
			.from(digestSends)
			.where(eq(digestSends.userSub, "eve"));
		expect(rows).toHaveLength(0);
	});

	test("digest.opt-out: with the Digest off nothing is sent and no job starts", async () => {
		await user("finn");
		await seedThread(client, "finn", { notify: false });
		await client`update profiles set digest_enabled = false where user_sub = 'finn'`;
		const jobs: { name: string; data: unknown }[] = [];
		const send: JobSender = {
			async send(name, data) {
				jobs.push({ name, data });
				return "job";
			},
		};
		await fanOutDigest(database.db, send, NOW);
		const day = digestDay(NOW);
		expect(jobs).toContainEqual({
			name: "digest.send",
			data: { userSub: "dana", day },
		});
		expect(jobs.some((j) => JSON.stringify(j.data).includes("finn"))).toBe(
			false,
		);
		expect(await sendDigest(deps(NOW), "finn", day)).toBe("off");
		expect(mailsTo("finn@example.com")).toHaveLength(0);
	});

	test("digest.daily: a mailbox in error is mentioned in the first Digest after it, not the next", async () => {
		await user("gil");
		const { mailboxId } = await seedThread(client, "gil", { notify: false });
		await database.db
			.update(mailboxes)
			.set({
				status: "error",
				statusDetail: "Token has been expired or revoked.",
			})
			.where(eq(mailboxes.id, mailboxId));

		expect(await sendDigest(deps(NOW), "gil", digestDay(NOW))).toBe("sent");
		expect(await sendDigest(deps(NEXT_DAY), "gil", digestDay(NEXT_DAY))).toBe(
			"sent",
		);
		const [first, second] = mailsTo("gil@example.com");
		expect(first?.text).toContain(
			"Jobs can no longer read gil@mailbox.example",
		);
		expect(first?.text).toContain(`${BASE}/settings/mailboxes`);
		expect(second?.text).not.toContain("can no longer read");
		const [box] = await database.db
			.select({ noted: mailboxes.disconnectNotedAt })
			.from(mailboxes)
			.where(and(eq(mailboxes.id, mailboxId)));
		expect(box?.noted).toEqual(NOW);
		// The second Digest asks for Roles since the first one went out.
		expect(
			rolesAsked.filter((r) => r.sub === "gil").map((r) => r.since),
		).toEqual([new Date(NOW.getTime() - 86_400_000), NOW]);
	});

	test("digest.run and digest.send through the worker handlers", async () => {
		process.env.PUBLIC_ORIGINS = BASE;
		await user("hana");
		await seedThread(client, "hana", { notify: false });
		const jobs: { name: string; data: unknown }[] = [];
		const clock = createFixtureClock(null);
		const workerDeps: WorkerDeps = {
			db: database.db,
			send: {
				async send(name, data) {
					jobs.push({ name, data });
					return "job";
				},
			},
			externals: {
				llm: createFixtureLlm({ db: database.db, stateDir }),
				google: createFixtureGoogle(stateDir),
				imap: createFixtureImap(stateDir),
				smtp: createFixtureSmtp(stateDir),
				http: createFixtureHttp({ stateDir }),
				noreply,
				clock,
				fake: true,
			},
			comp: { recordFromStatedPay: async () => null },
			market: { bucketsForCompany: async () => [] },
			roles: rolesSeam,
			clock,
		};
		const ctx = { jobId: "j", signal: new AbortController().signal };
		const handlers = createDigestHandlers();
		await handlers["digest.run"]({}, workerDeps, ctx);
		const day = digestDay(clock.now());
		expect(jobs).toContainEqual({
			name: "digest.send",
			data: { userSub: "hana", day },
		});
		await handlers["digest.send"]({ userSub: "hana", day }, workerDeps, ctx);
		const [mail] = mailsTo("hana@example.com");
		expect(mail?.text).toContain(`${BASE}/inbox/`);
	});
});

describe.skipIf(!testAdminUrl)("Auto Probes in the Digest (spec 002)", () => {
	/** A thread whose Draft left at `sentAt`, by an Auto Probe or an Approval. */
	async function sentThread(
		sub: string,
		company: string,
		role: string,
		sentAt: Date,
		sentBy: "auto_probe" | "approval" = "auto_probe",
	) {
		const { threadId, draftId } = await seedThread(client, sub, {
			notify: false,
			company,
			role,
		});
		await client`
			update drafts set state = 'sent', sent_by = ${sentBy}, sent_at = ${sentAt},
				auto_send_at = ${sentBy === "auto_probe" ? sentAt : null},
				approved_at = ${sentAt}, sending_at = ${sentAt}
			where id = ${draftId}`;
		await client`update recruiter_threads set state = 'replied' where id = ${threadId}`;
		return threadId;
	}

	test("digest.lists-auto-probes, digest.skip-empty: two Auto Probes sent since the last Digest make a Digest on their own, with company, role and time", async () => {
		await user("ivy");
		const first = await sentThread(
			"ivy",
			"Kestrel Trading",
			"Staff Systems Engineer",
			new Date("2026-12-13T11:12:00Z"),
		);
		const second = await sentThread(
			"ivy",
			"Orbital AI",
			"Staff ML Engineer",
			new Date("2026-12-13T15:30:00Z"),
		);
		// Before the last Digest (a day ago for a first one), and sent by an Approval: neither listed.
		await sentThread(
			"ivy",
			"Old Co",
			"Old Role",
			new Date("2026-12-13T06:00:00Z"),
		);
		await sentThread(
			"ivy",
			"Approved Co",
			"Approved Role",
			new Date("2026-12-13T16:00:00Z"),
			"approval",
		);

		expect(await sendDigest(deps(NOW), "ivy", digestDay(NOW))).toBe("sent");
		const [mail] = mailsTo("ivy@example.com");
		expect(mail?.subject).toBe("Jobs: 2 Auto Probes sent");
		expect(mail?.text).toContain("Auto Probes sent in your name");
		expect(mail?.text).toContain(
			`- Staff Systems Engineer at Kestrel Trading, Sun 11:12\n  ${BASE}/inbox/${first}`,
		);
		expect(mail?.text).toContain(
			`- Staff ML Engineer at Orbital AI, Sun 15:30\n  ${BASE}/inbox/${second}`,
		);
		expect(mail?.text).not.toContain("Old Co");
		expect(mail?.text).not.toContain("Approved Co");
		expect(mail?.text).not.toContain("Drafts waiting");
	});

	test("digest.lists-auto-probes: the next Digest lists only Auto Probes sent after the last one went out", async () => {
		const later = await sentThread(
			"ivy",
			"Halyard Capital",
			"Staff Low-Latency Engineer",
			new Date("2026-12-14T09:00:00Z"),
		);
		expect(await sendDigest(deps(NEXT_DAY), "ivy", digestDay(NEXT_DAY))).toBe(
			"sent",
		);
		const [, mail] = mailsTo("ivy@example.com");
		expect(mail?.subject).toBe("Jobs: 1 Auto Probe sent");
		expect(mail?.text).toContain(`${BASE}/inbox/${later}`);
		expect(mail?.text).not.toContain("Kestrel Trading");
	});

	test("digest.lists-auto-probes: the time is in the User's time zone", async () => {
		await user("jay");
		await client`update profiles set time_zone = 'America/New_York' where user_sub = 'jay'`;
		await sentThread(
			"jay",
			"Kestrel Trading",
			"Staff Systems Engineer",
			new Date("2026-12-13T15:30:00Z"),
		);
		expect(await sendDigest(deps(NOW), "jay", digestDay(NOW))).toBe("sent");
		const [mail] = mailsTo("jay@example.com");
		expect(mail?.text).toContain(
			"Staff Systems Engineer at Kestrel Trading, Sun 10:30",
		);
	});

	test("fit.decline-draft: a waiting decline Draft is listed as a Decline", async () => {
		await user("kit");
		const { draftId } = await seedThread(client, "kit", { notify: false });
		await client`update drafts set kind = 'decline', variant = 'decline' where id = ${draftId}`;
		expect(await sendDigest(deps(NOW), "kit", digestDay(NOW))).toBe("sent");
		const [mail] = mailsTo("kit@example.com");
		expect(mail?.text).toContain(
			"- Decline to Priya Shah: Senior Platform Engineer at Helix Payments",
		);
	});
});
