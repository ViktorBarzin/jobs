/**
 * Mailbox server functions (contracts/server-functions.md, "Mailboxes").
 * Safe to import from components: Start replaces each handler with an RPC
 * stub in the client bundle. Gmail connect starts at the
 * `/api/mailboxes/google/start` route, a browser redirect.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { webJobs } from "../jobs/send.server";
import { requireUserSub } from "../me.server";
import {
	type ConnectImapResult,
	connectImapInput,
	connectImapMailbox,
	disconnectInput,
	disconnectMailboxFor,
	listMailboxViews,
	type MailboxContext,
	type MailboxView,
	startHistoryInput,
	startHistoryScanFor,
} from "./mailboxes.server";

export type { ConnectImapResult, MailboxView } from "./mailboxes.server";

function context(): MailboxContext {
	const db = pool.getDb();
	return { db, externals: externals(db), jobs: webJobs };
}

export const listMailboxes = createServerFn({ method: "GET" }).handler(
	async (): Promise<MailboxView[]> => {
		const { sub } = await requireUserSub(getRequest());
		return listMailboxViews(pool.getDb(), sub);
	},
);

export const connectImap = createServerFn({ method: "POST" })
	.validator(connectImapInput)
	.handler(async ({ data }): Promise<ConnectImapResult> => {
		const { sub } = await requireUserSub(getRequest());
		return connectImapMailbox(context(), sub, data);
	});

export const disconnectMailbox = createServerFn({ method: "POST" })
	.validator(disconnectInput)
	.handler(async ({ data }): Promise<{ ok: true }> => {
		const { sub } = await requireUserSub(getRequest());
		return disconnectMailboxFor(context(), sub, data.id);
	});

export const startHistoryScan = createServerFn({ method: "POST" })
	.validator(startHistoryInput)
	.handler(async ({ data }): Promise<{ ok: true }> => {
		const { sub } = await requireUserSub(getRequest());
		return startHistoryScanFor(context(), sub, data);
	});
