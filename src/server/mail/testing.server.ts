/**
 * Test only: a fake world for the mailboxes tests. A migrated test
 * database, the fixture fakes over a temp state directory (no request
 * leaves the machine), a JobSender that records what it is given, and
 * helpers to seed Users and Connected Mailboxes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";

import { encryptSecret } from "../crypto.server";
import {
	llmKeys,
	type MailboxKind,
	mailboxes,
	memberChecks,
} from "../db/schema.server";
import type { Externals } from "../externals/index.server";
import { createFixtureClock, setFixtureClock } from "../fakes/clock.server";
import { createFixtureGoogle } from "../fakes/fixture-google.server";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import { createFixtureImap } from "../fakes/fixture-imap.server";
import { createFixtureLlm, type FixtureLlm } from "../fakes/fixture-llm.server";
import { createFixtureNoreply } from "../fakes/fixture-noreply.server";
import { createFixtureSmtp } from "../fakes/fixture-smtp.server";
import { createTestDb, type TestDb } from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import type { WorkerDeps } from "../seams";

export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 0x2a).toString("base64");
/** The fixture clock's now in these tests. */
export const NOW = new Date("2026-12-26T12:00:00Z");

export interface SentJob {
	name: string;
	data: Record<string, unknown>;
	inTx: boolean;
}

export interface MailWorld {
	db: TestDb["db"];
	stateDir: string;
	llm: FixtureLlm;
	externals: Externals;
	deps: WorkerDeps;
	/** Jobs sent through `deps.send`, in order. */
	jobs: SentJob[];
	/** Throws instead of sending the nth job from now (1-based): a worker killed mid-batch. */
	crashOnSend(nth: number): void;
	drop(): Promise<void>;
}

export async function createMailWorld(prefix: string): Promise<MailWorld> {
	process.env.APP_ENCRYPTION_KEY ??= TEST_ENCRYPTION_KEY;
	const database = await createTestDb(prefix);
	const stateDir = mkdtempSync(join(tmpdir(), `jobs-${prefix}-`));
	setFixtureClock(stateDir, NOW);
	const llm = createFixtureLlm({ db: database.db, stateDir });
	const clock = createFixtureClock(stateDir);
	const externals: Externals = {
		llm,
		google: createFixtureGoogle(stateDir),
		imap: createFixtureImap(stateDir),
		smtp: createFixtureSmtp(stateDir),
		http: createFixtureHttp({ stateDir }),
		noreply: createFixtureNoreply(stateDir),
		clock,
		fake: true,
	};
	const jobs: SentJob[] = [];
	let crashIn: number | null = null;
	const send: JobSender = {
		async send(name, data, options) {
			if (crashIn !== null) {
				crashIn -= 1;
				if (crashIn === 0) {
					crashIn = null;
					throw new Error("worker killed");
				}
			}
			if (options?.tx) await options.tx.execute(sql`select 1`);
			jobs.push({
				name,
				data: { ...(data as Record<string, unknown>) },
				inTx: Boolean(options?.tx),
			});
			return crypto.randomUUID();
		},
	};
	const deps: WorkerDeps = {
		db: database.db,
		send,
		externals,
		comp: {
			async recordFromStatedPay() {
				throw new Error("the mailboxes unit records no Comp Points");
			},
		},
		market: {
			async bucketsForCompany() {
				return [];
			},
		},
		roles: {
			async newMatchingRoles() {
				return [];
			},
		},
		clock,
	};
	return {
		db: database.db,
		stateDir,
		llm,
		externals,
		deps,
		jobs,
		crashOnSend(nth) {
			crashIn = nth;
		},
		async drop() {
			await database.drop();
			rmSync(stateDir, { recursive: true, force: true });
		},
	};
}

export interface SeedUserOptions {
	/** `house`: the Admin; `own`: an LLM Key; `none`: neither. */
	llm: "house" | "own" | "none";
}

export async function seedUser(
	world: MailWorld,
	sub: string,
	options: SeedUserOptions,
): Promise<void> {
	await world.db
		.insert(memberChecks)
		.values({
			sub,
			username: sub,
			member: true,
			admin: options.llm === "house",
			source: "id_token",
			checkedAt: new Date(),
		})
		.onConflictDoNothing();
	if (options.llm === "own") {
		const secret = await encryptSecret(
			{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
			"sk-fixture-own-key",
		);
		await world.db
			.insert(llmKeys)
			.values({
				userSub: sub,
				kind: "anthropic",
				model: "claude-fixture",
				secret,
				checkedAt: new Date(),
			})
			.onConflictDoNothing();
	}
}

export interface SeedMailboxOptions {
	kind?: MailboxKind;
	address?: string;
	/** IMAP username (the fixture IMAP keys its folders on it), or the Gmail address. */
	username?: string;
	/** IMAP password or Google refresh token. */
	secret?: string;
	historyMonths?: number;
	historyState?: "not_started" | "running" | "done" | "skipped" | "failed";
	gmailHistoryId?: string | null;
	draftsNotBefore?: Date;
	/** IMAP host; the fixture IMAP refuses to connect to one starting `unreachable`. */
	imapHost?: string;
}

/** A connected mailbox whose live position starts at the beginning of the fake INBOX. */
export async function seedMailbox(
	world: MailWorld,
	sub: string,
	options: SeedMailboxOptions = {},
): Promise<{ id: string; address: string; username: string }> {
	const kind = options.kind ?? "imap";
	const address = options.address ?? `${sub}@candidate.example`;
	const username = options.username ?? `${sub}-imap`;
	const [row] = await world.db
		.insert(mailboxes)
		.values({
			userSub: sub,
			kind,
			address,
			status: "connected",
			...(kind === "imap"
				? {
						imapHost: options.imapHost ?? "imap.candidate.example",
						imapPort: 993,
						smtpHost: "smtp.candidate.example",
						smtpPort: 587,
						username,
						sentFolder: "Sent",
						imapUidvalidity: 1_700_000_000,
						imapLastUid: 0,
					}
				: { gmailHistoryId: options.gmailHistoryId ?? "1000" }),
			historyMonths: options.historyMonths ?? 0,
			historyState: options.historyState ?? "skipped",
			...(options.draftsNotBefore
				? { draftsNotBefore: options.draftsNotBefore }
				: {}),
		})
		.returning({ id: mailboxes.id });
	if (!row) throw new Error("no mailbox");
	const secret = await encryptSecret(
		{ table: "mailboxes", column: "secret", rowId: row.id, userSub: sub },
		options.secret ?? "app-password",
	);
	await world.db
		.update(mailboxes)
		.set({ secret })
		.where(eq(mailboxes.id, row.id));
	return { id: row.id, address, username };
}
