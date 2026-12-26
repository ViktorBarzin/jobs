/**
 * The Admin's usage view (`access.single-admin`): counts only. No query
 * here returns another User's content, address or `sub`.
 */
import { count, eq, gte, ne } from "drizzle-orm";

import {
	type DraftState,
	drafts,
	googleGrantLedger,
	llmUsage,
	mailboxes,
	memberChecks,
} from "../db/schema.server";
import type { Db } from "../db.server";

export interface AdminUsage {
	days: 7 | 30;
	/** Members who have signed in. */
	users: number;
	/** Mailboxes not disconnected, by kind. */
	mailboxes: { gmail: number; imap: number };
	/** Google accounts that ever granted access, of Google's lifetime cap of 100. */
	googleGrants: number;
	/** LLM calls in the window. */
	llmCalls: { backend: string; purpose: string; ok: boolean; count: number }[];
	/** Drafts made in the window, by state. */
	drafts: { waiting: number; sent: number; ignored: number; failed: number };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function loadAdminUsage(
	db: Db,
	days: 7 | 30,
	now: Date,
): Promise<AdminUsage> {
	const since = new Date(now.getTime() - days * DAY_MS);
	const [users] = await db
		.select({ n: count() })
		.from(memberChecks)
		.where(eq(memberChecks.member, true));
	const boxes = await db
		.select({ kind: mailboxes.kind, n: count() })
		.from(mailboxes)
		.where(ne(mailboxes.status, "disconnected"))
		.groupBy(mailboxes.kind);
	const [grants] = await db.select({ n: count() }).from(googleGrantLedger);
	const calls = await db
		.select({
			backend: llmUsage.backend,
			purpose: llmUsage.purpose,
			ok: llmUsage.ok,
			count: count(),
		})
		.from(llmUsage)
		.where(gte(llmUsage.at, since))
		.groupBy(llmUsage.backend, llmUsage.purpose, llmUsage.ok)
		.orderBy(llmUsage.backend, llmUsage.purpose, llmUsage.ok);
	const states = await db
		.select({ state: drafts.state, n: count() })
		.from(drafts)
		.where(gte(drafts.createdAt, since))
		.groupBy(drafts.state);
	const draftCount = (state: DraftState) =>
		states.find((s) => s.state === state)?.n ?? 0;
	return {
		days,
		users: users?.n ?? 0,
		mailboxes: {
			gmail: boxes.find((b) => b.kind === "gmail")?.n ?? 0,
			imap: boxes.find((b) => b.kind === "imap")?.n ?? 0,
		},
		googleGrants: grants?.n ?? 0,
		llmCalls: calls,
		drafts: {
			waiting: draftCount("waiting"),
			sent: draftCount("sent"),
			ignored: draftCount("ignored"),
			failed: draftCount("failed"),
		},
	};
}
