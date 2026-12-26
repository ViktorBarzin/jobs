/**
 * Connected Mailboxes (spec 003 contracts/operations.md). Gmail consent is
 * a browser step (`api.gmail-link`): `start_gmail_connect` answers the URL
 * the web's Gmail button opens, and the API cannot finish it.
 */
import { z } from "zod";

import { externals } from "../../../externals/index.server";
import {
	type ConnectImapResult,
	connectImapInput,
	connectImapMailbox,
	DEFAULT_HISTORY_MONTHS,
	disconnectInput,
	disconnectMailboxFor,
	listMailboxViews,
	type MailboxContext,
	type MailboxView,
	startHistoryInput,
	startHistoryScanFor,
} from "../../../mail/mailboxes.server";
import { defineOperation, type OperationContext } from "../../operation.server";
import {
	answerOf,
	connectImapAnswer,
	gmailStartAnswer,
	mailboxesAnswer,
	okAnswer,
} from "./answers.server";

function mailboxContext(ctx: OperationContext): MailboxContext {
	return { db: ctx.db, externals: externals(ctx.db), jobs: ctx.jobs };
}

export const listMailboxesOperation = defineOperation({
	name: "list_mailboxes",
	method: "GET",
	path: "/mailboxes",
	scope: "read",
	summary:
		"The Connected Mailboxes: address, kind, status, last poll and History Scan state.",
	webFunction: "listMailboxes",
	annotations: {},
	input: z.object({}),
	output: answerOf<MailboxView[]>()(mailboxesAnswer),
	run: (ctx) => listMailboxViews(ctx.db, ctx.caller.sub),
});

export const connectImapOperation = defineOperation({
	name: "connect_imap",
	method: "POST",
	path: "/mailboxes/imap",
	scope: "full",
	summary:
		"Connect a mailbox by IMAP and SMTP; Jobs logs in to both before it saves.",
	description:
		"historyMonths 0 skips the History Scan. The password is stored encrypted and never returned.",
	webFunction: "connectImap",
	annotations: {},
	input: connectImapInput,
	output: answerOf<ConnectImapResult>()(connectImapAnswer),
	run: (ctx, input) =>
		connectImapMailbox(mailboxContext(ctx), ctx.caller.sub, input),
});

export const startGmailConnectOperation = defineOperation({
	name: "start_gmail_connect",
	method: "POST",
	path: "/mailboxes/gmail",
	scope: "full",
	summary:
		"The link that starts a Gmail connect; the User opens it in a browser signed in to Jobs.",
	description:
		"Google's consent needs the User's browser, so the API cannot finish the connect. historyMonths 0 skips the History Scan.",
	webFunction: null,
	annotations: {},
	input: z.object({
		historyMonths: connectImapInput.shape.historyMonths.default(
			DEFAULT_HISTORY_MONTHS,
		),
	}),
	output: gmailStartAnswer,
	run: async (ctx, input) => ({
		url: new URL(
			`/api/mailboxes/google/start?historyMonths=${input.historyMonths}`,
			ctx.origin,
		).toString(),
	}),
});

export const disconnectMailboxOperation = defineOperation({
	name: "disconnect_mailbox",
	method: "DELETE",
	path: "/mailboxes/{id}",
	scope: "full",
	summary:
		"Disconnect a mailbox: its secret is deleted and Gmail access revoked.",
	webFunction: "disconnectMailbox",
	annotations: { destructive: true },
	input: disconnectInput,
	output: okAnswer,
	run: (ctx, input) =>
		disconnectMailboxFor(mailboxContext(ctx), ctx.caller.sub, input.id),
});

export const startHistoryScanOperation = defineOperation({
	name: "start_history_scan",
	method: "POST",
	path: "/mailboxes/{id}/history-scan",
	scope: "full",
	summary:
		"Start a History Scan of the last 1, 3, 6 or 12 months of a connected mailbox.",
	webFunction: "startHistoryScan",
	annotations: {},
	input: startHistoryInput,
	output: okAnswer,
	run: (ctx, input) =>
		startHistoryScanFor(mailboxContext(ctx), ctx.caller.sub, input),
});

export const mailboxOperations = [
	listMailboxesOperation,
	connectImapOperation,
	startGmailConnectOperation,
	disconnectMailboxOperation,
	startHistoryScanOperation,
] as const;
