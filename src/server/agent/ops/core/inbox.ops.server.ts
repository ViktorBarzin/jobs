/**
 * The Inbox, Drafts and Company Research (spec 003 contracts/operations.md).
 * An Approval through a Full key or a JWT is the User's Approval
 * (`api.approval`): `approve_draft` calls `approveDraftFor`, as the web's
 * Send does. Another User's thread or Draft is 404 (`api.own-data-only`).
 *
 * The inputs are the web server functions' own (inbox.functions.ts and
 * research.functions.ts declare them inline, so they are restated here
 * field for field).
 */
import { z } from "zod";

import type { DraftCheck } from "../../../drafts/compose";
import { externals } from "../../../externals/index.server";
import {
	type CancelAutoProbeResult,
	cancelAutoProbeFor,
} from "../../../inbox/auto-probe-state.server";
import {
	type ApproveResult,
	approveDraftFor,
	checkDraftText,
	getThreadDetail,
	type InboxPage,
	ignoreDraftFor,
	inboxPage,
	type RequestDraftResult,
	requestDraftFor,
	type ThreadDetail,
	undoDraftFor,
} from "../../../inbox/inbox.server";
import { draftRequestKind } from "../../../jobs/queues.server";
import { hasLlm } from "../../../me.server";
import {
	type ResearchView,
	requestResearchFor,
	researchForThread,
} from "../../../research/research.server";
import { defineOperation } from "../../operation.server";
import {
	answerOf,
	approveAnswer,
	cancelAutoProbeAnswer,
	draftChecksAnswer,
	ignoreAnswer,
	inboxPageAnswer,
	requestDraftAnswer,
	requestResearchAnswer,
	researchAnswer,
	threadDetailAnswer,
	undoAnswer,
} from "./answers.server";

const draftId = z.uuid();
const body = z.string().trim().min(1).max(10_000);
const draftInput = z.object({ draftId });
const threadInput = z.object({ threadId: z.uuid() });

export const listThreadsOperation = defineOperation({
	name: "list_threads",
	method: "GET",
	path: "/threads",
	scope: "read",
	summary:
		"Recruiter Threads with their open Draft, newest first; view=waiting is what needs the User.",
	description:
		'Answers { "blocked": "no_llm_key" } for a User with no LLM Key: Jobs reads no mail without one. Pass nextCursor as cursor for the next page.',
	webFunction: "listInbox",
	annotations: {},
	input: z.object({
		view: z.enum(["waiting", "all"]),
		cursor: z.string().max(512).optional(),
	}),
	output: answerOf<InboxPage>()(inboxPageAnswer),
	run: async (ctx, input) => {
		if (!(await hasLlm(ctx.db, ctx.caller.user)))
			return { blocked: "no_llm_key" } as const;
		return inboxPage(ctx.db, ctx.caller.sub, input.view, input.cursor);
	},
});

export const getThreadOperation = defineOperation({
	name: "get_thread",
	method: "GET",
	path: "/threads/{id}",
	scope: "read",
	summary:
		"One Recruiter Thread: extracted fields, messages, every Draft, the open Draft with its checklist, and research.",
	webFunction: "getThread",
	annotations: {},
	input: z.object({ id: z.uuid() }),
	output: answerOf<ThreadDetail>()(threadDetailAnswer),
	run: (ctx, input) => getThreadDetail(ctx.db, ctx.caller.sub, input.id),
});

export const checkDraftOperation = defineOperation({
	name: "check_draft",
	method: "POST",
	path: "/drafts/{draftId}/check",
	scope: "read",
	summary:
		"The Draft checklist for a text: no numbers about the User, no Floor, and the ask. Changes nothing.",
	webFunction: "checkDraft",
	annotations: {},
	input: z.object({ draftId, body: z.string().max(10_000) }),
	output: answerOf<DraftCheck[]>()(draftChecksAnswer),
	run: (ctx, input) =>
		checkDraftText(ctx.db, ctx.caller.sub, input.draftId, input.body),
});

export const approveDraftOperation = defineOperation({
	name: "approve_draft",
	method: "POST",
	path: "/drafts/{draftId}/approve",
	scope: "full",
	summary:
		"Send a Draft as written, or with an edited body: the User's Approval. Undo works until undoUntil.",
	description:
		"Refused with reason numbers when the text states a number about the User's pay or Floor.",
	webFunction: "approveDraft",
	annotations: { openWorld: true },
	input: z.object({ draftId, body: body.optional() }),
	output: answerOf<ApproveResult>()(approveAnswer),
	run: (ctx, input) =>
		approveDraftFor(
			ctx.db,
			ctx.caller.sub,
			{
				draftId: input.draftId,
				...(input.body ? { body: input.body } : {}),
			},
			{ jobs: ctx.jobs, source: null },
		),
});

export const ignoreDraftOperation = defineOperation({
	name: "ignore_draft",
	method: "POST",
	path: "/drafts/{draftId}/ignore",
	scope: "full",
	summary: "Ignore a Draft: nothing is sent and the thread is ignored.",
	webFunction: "ignoreDraft",
	annotations: {},
	input: draftInput,
	output: answerOf<Awaited<ReturnType<typeof ignoreDraftFor>>>()(ignoreAnswer),
	run: (ctx, input) => ignoreDraftFor(ctx.db, ctx.caller.sub, input.draftId),
});

export const undoDraftOperation = defineOperation({
	name: "undo_draft",
	method: "POST",
	path: "/drafts/{draftId}/undo",
	scope: "full",
	summary:
		"Undo a Send inside its hold, or an Ignore; the Draft waits again with its edits.",
	webFunction: "undoDraft",
	annotations: {},
	input: draftInput,
	output: answerOf<Awaited<ReturnType<typeof undoDraftFor>>>()(undoAnswer),
	run: (ctx, input) => undoDraftFor(ctx.db, ctx.caller.sub, input.draftId),
});

export const cancelAutoProbeOperation = defineOperation({
	name: "cancel_auto_probe",
	method: "POST",
	path: "/drafts/{draftId}/cancel-auto-probe",
	scope: "full",
	summary: "Cancel a scheduled Auto Probe: the Draft then waits for Approval.",
	webFunction: "cancelAutoProbe",
	annotations: {},
	input: draftInput,
	output: answerOf<CancelAutoProbeResult>()(cancelAutoProbeAnswer),
	run: (ctx, input) =>
		cancelAutoProbeFor(ctx.db, ctx.caller.sub, input.draftId),
});

export const requestDraftOperation = defineOperation({
	name: "request_draft",
	method: "POST",
	path: "/threads/{threadId}/draft",
	scope: "full",
	summary:
		"Ask for a Draft on a thread with no open Draft: kind reply is the Draft new mail would get, kind decline a polite decline.",
	description:
		"The Draft is written in the background and waits for Approval: read it with get_thread. Refused with reason draft_open while the thread has an open Draft; 409 no_llm_key without an LLM Key, 409 llm_stopped while the LLM run is stopped.",
	webFunction: "requestDraft",
	annotations: {},
	input: z.object({ threadId: z.uuid(), kind: draftRequestKind }),
	output: answerOf<RequestDraftResult>()(requestDraftAnswer),
	run: (ctx, input) =>
		requestDraftFor(ctx.db, ctx.caller.user, input, ctx.jobs),
});

export const getResearchOperation = defineOperation({
	name: "get_research",
	method: "GET",
	path: "/threads/{threadId}/research",
	scope: "read",
	summary:
		"The latest Company Research report for the thread's company, as Markdown; null before any.",
	webFunction: "getResearch",
	annotations: {},
	input: threadInput,
	output: answerOf<ResearchView>()(researchAnswer),
	run: (ctx, input) =>
		researchForThread(ctx.db, ctx.caller.sub, input.threadId),
});

export const requestResearchOperation = defineOperation({
	name: "request_research",
	method: "POST",
	path: "/threads/{threadId}/research",
	scope: "full",
	summary:
		"Start Company Research for the thread's company; a report under 24 hours old is reused.",
	description: "The report takes minutes: read it with get_research.",
	webFunction: "requestResearch",
	annotations: {},
	input: threadInput,
	output: answerOf<Awaited<ReturnType<typeof requestResearchFor>>>()(
		requestResearchAnswer,
	),
	run: (ctx, input) =>
		requestResearchFor(
			{
				db: ctx.db,
				llm: externals(ctx.db).llm,
				send: ctx.jobs,
				now: ctx.clock.now(),
			},
			ctx.caller.sub,
			input.threadId,
		),
});

export const inboxOperations = [
	listThreadsOperation,
	getThreadOperation,
	checkDraftOperation,
	approveDraftOperation,
	ignoreDraftOperation,
	undoDraftOperation,
	cancelAutoProbeOperation,
	requestDraftOperation,
	getResearchOperation,
	requestResearchOperation,
] as const;
