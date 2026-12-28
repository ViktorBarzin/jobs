/**
 * Test only: a fake world for the drafts and inbox tests. A migrated test
 * database, the fixture fakes over a temp state directory (no request leaves
 * the machine), a CompSeam that records what it is given, and helpers that
 * file a corpus mail as the mailboxes unit does: one Recruiter Thread with
 * its message, ready for `thread.process`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

import type { ProbeTopics } from "#/lib/probe-topics";
import { encryptSecret } from "../crypto.server";
import {
	mailboxes,
	memberChecks,
	profiles,
	recruiterThreads,
	type ThreadOrigin,
	threadMessages,
} from "../db/schema.server";
import type { Externals } from "../externals/index.server";
import { parseRawMessage } from "../externals/parse-mail.server";
import type { RawMessage } from "../externals/types";
import { createFixtureClock, setFixtureClock } from "../fakes/clock.server";
import { corpusSource, prepareEml } from "../fakes/corpus.server";
import { createFixtureGoogle } from "../fakes/fixture-google.server";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import { createFixtureImap } from "../fakes/fixture-imap.server";
import { createFixtureLlm, type FixtureLlm } from "../fakes/fixture-llm.server";
import { createFixtureNoreply } from "../fakes/fixture-noreply.server";
import { createFixtureSmtp } from "../fakes/fixture-smtp.server";
import { createTestDb, type TestDb } from "../fakes/test-database.server";
import type { JobSender } from "../jobs/send.server";
import type { CompPointInput, CompSeam, WorkerDeps } from "../seams";

export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 0x2a).toString("base64");
/** The fixture clock's now in these tests. */
export const NOW = new Date("2026-12-26T12:00:00Z");

export interface SentJob {
	name: string;
	data: unknown;
	inTx: boolean;
}

export interface World {
	db: TestDb["db"];
	url: string;
	stateDir: string;
	llm: FixtureLlm;
	deps: WorkerDeps;
	/** What the CompSeam was asked to record, in order. */
	compCalls: CompPointInput[];
	/** Jobs sent through `deps.send`. */
	jobs: SentJob[];
	drop(): Promise<void>;
}

export async function createWorld(prefix: string): Promise<World> {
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
	const compCalls: CompPointInput[] = [];
	const comp: CompSeam = {
		async recordFromStatedPay(_tx, input) {
			compCalls.push(input);
			return { compPointId: crypto.randomUUID() };
		},
	};
	const jobs: SentJob[] = [];
	const send: JobSender = {
		async send(name, data, options) {
			jobs.push({ name, data, inTx: Boolean(options?.tx) });
			return crypto.randomUUID();
		},
	};
	const deps: WorkerDeps = {
		db: database.db,
		send,
		externals,
		comp,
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
		url: database.url,
		stateDir,
		llm,
		deps,
		compCalls,
		jobs,
		async drop() {
			await database.drop();
			rmSync(stateDir, { recursive: true, force: true });
		},
	};
}

export interface UserOptions {
	admin?: boolean;
	floorGbp?: number | null;
	currentPayGbp?: number | null;
	probeTemplate?: string;
	/** The Probe Topics; the default set when absent. */
	probeTopics?: ProbeTopics;
	/** The Brief (spec 002); none by default. */
	brief?: string;
	/** Auto Probe on since `enabledAt` (needs `brief`), with its cap (10 by default). */
	autoProbe?: { enabledAt: Date; dailyCap?: number };
	timeZone?: string;
}

/** A User on the house model (member_checks.admin), with a Profile and an IMAP mailbox. */
export async function seedUser(
	world: World,
	sub: string,
	options: UserOptions = {},
): Promise<{ mailboxId: string; address: string; username: string }> {
	await world.db
		.insert(memberChecks)
		.values({
			sub,
			username: sub,
			member: true,
			admin: options.admin ?? true,
			source: "id_token",
			checkedAt: new Date(),
		})
		.onConflictDoNothing();
	await world.db
		.insert(profiles)
		.values({
			userSub: sub,
			level: "senior",
			floorGbp: options.floorGbp ?? null,
			currentPayGbp: options.currentPayGbp ?? null,
			...(options.probeTemplate
				? { probeTemplate: options.probeTemplate }
				: {}),
			...(options.probeTopics ? { probeTopics: options.probeTopics } : {}),
			...(options.brief ? { brief: options.brief } : {}),
			...(options.autoProbe
				? {
						autoProbeEnabled: true,
						autoProbeEnabledAt: options.autoProbe.enabledAt,
						autoProbeDailyCap: options.autoProbe.dailyCap ?? 10,
					}
				: {}),
			...(options.timeZone ? { timeZone: options.timeZone } : {}),
			privacyAcceptedAt: new Date(),
		})
		.onConflictDoNothing();
	const address = "alex.morgan@candidate.example";
	const username = `${sub}-imap`;
	const [mailbox] = await world.db
		.insert(mailboxes)
		.values({
			userSub: sub,
			kind: "imap",
			address,
			status: "connected",
			imapHost: "imap.candidate.example",
			imapPort: 993,
			smtpHost: "smtp.candidate.example",
			smtpPort: 587,
			username,
			sentFolder: "Sent",
		})
		.returning({ id: mailboxes.id });
	if (!mailbox) throw new Error("no mailbox");
	const secret = await encryptSecret(
		{ table: "mailboxes", column: "secret", rowId: mailbox.id, userSub: sub },
		"app-password",
	);
	await world.db
		.update(mailboxes)
		.set({ secret })
		.where(eq(mailboxes.id, mailbox.id));
	return { mailboxId: mailbox.id, address, username };
}

export async function corpusMessage(
	name: string,
	options: { daysAgo?: number; now?: Date } = {},
): Promise<RawMessage> {
	const text = corpusSource(name);
	// A mail with no X-Fixture-Days-Ago arrives now, so it is recent enough for a Draft.
	const daysAgo =
		options.daysAgo ?? (/^x-fixture-days-ago:/im.test(text) ? undefined : 0);
	const source = prepareEml(text, {
		now: options.now ?? NOW,
		...(daysAgo === undefined ? {} : { daysAgo }),
	});
	return parseRawMessage(source);
}

function addressList(raw: RawMessage["to"]): string {
	return raw
		.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
		.join(", ");
}

/**
 * Files a corpus mail as the mailboxes unit does: into `threadId` when
 * given, else into a new Recruiter Thread. Returns the ids `thread.process`
 * takes.
 */
export async function deliver(
	world: World,
	sub: string,
	mailboxId: string,
	name: string,
	options: {
		threadId?: string;
		daysAgo?: number;
		/** The mail's date is this, less `daysAgo`; NOW by default. */
		now?: Date;
		/** How a new thread came in; `live` by default. */
		origin?: ThreadOrigin;
	} = {},
): Promise<{ threadId: string; messageId: string; raw: RawMessage }> {
	const raw = await corpusMessage(name, options);
	return world.db.transaction(async (tx) => {
		let threadId = options.threadId;
		if (!threadId) {
			const [thread] = await tx
				.insert(recruiterThreads)
				.values({
					userSub: sub,
					mailboxId,
					subject: raw.subject,
					recruiterName: raw.from.name || raw.from.address,
					recruiterEmail: raw.from.address,
					recruiterKind: "agency",
					state: "waiting",
					origin: options.origin ?? "live",
					lastRecruiterMessageAt: raw.date,
				})
				.returning({ id: recruiterThreads.id });
			if (!thread) throw new Error("no thread");
			threadId = thread.id;
		} else {
			await tx
				.update(recruiterThreads)
				.set({ lastRecruiterMessageAt: raw.date })
				.where(eq(recruiterThreads.id, threadId));
		}
		const [message] = await tx
			.insert(threadMessages)
			.values({
				threadId,
				direction: "in",
				rfc822MessageId: raw.messageId ?? raw.key,
				inReplyTo: raw.inReplyTo,
				references: raw.references.join(" ") || null,
				fromAddr: raw.from.address,
				fromName: raw.from.name,
				toAddrs: addressList(raw.to),
				subject: raw.subject,
				bodyText: raw.text,
				at: raw.date,
			})
			.returning({ id: threadMessages.id });
		if (!message) throw new Error("no message");
		return { threadId, messageId: message.id, raw };
	});
}
