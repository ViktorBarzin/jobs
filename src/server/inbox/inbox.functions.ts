/**
 * Inbox server functions (contracts/server-functions.md, "Inbox and
 * Drafts"). Safe to import from components: Start replaces each handler with
 * an RPC stub in the client bundle. Every handler starts from the caller's
 * `sub`; a foreign id answers 404 (`access.own-data-only`).
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { CLIENT_ID_HEADER } from "@viktorbarzin/realtime/client";
import { sanitizeClientId } from "@viktorbarzin/realtime/server";
import { z } from "zod";
import { pool } from "../db.server";
import type { DraftCheck } from "../drafts/compose";
import { draftRequestKind } from "../jobs/queues.server";
import { webJobs } from "../jobs/send.server";
import { hasLlm, requireUserSub } from "../me.server";
import {
	type CancelAutoProbeResult,
	cancelAutoProbeFor,
} from "./auto-probe-state.server";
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
} from "./inbox.server";

export type { DraftCheck } from "../drafts/compose";
export type { CancelAutoProbeResult } from "./auto-probe-state.server";
export type {
	ApproveResult,
	DraftView,
	InboxDraft,
	InboxLlmError,
	InboxPage,
	InboxThread,
	OpenDraftView,
	RequestDraftResult,
	ThreadDetail,
	ThreadMessageView,
} from "./inbox.server";

const draftId = z.uuid();
const body = z.string().trim().min(1).max(10_000);

function sourceOf(request: Request): string | null {
	return sanitizeClientId(request.headers.get(CLIENT_ID_HEADER));
}

/** `{ blocked: "no_llm_key" }` for a User with no LLM Key who is not the Admin (`llm.no-key-no-mail`). */
export const listInbox = createServerFn({ method: "GET" })
	.validator(
		z.object({
			view: z.enum(["waiting", "all"]),
			cursor: z.string().max(512).optional(),
		}),
	)
	.handler(async ({ data }): Promise<InboxPage> => {
		const { user, sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		if (!(await hasLlm(db, user))) return { blocked: "no_llm_key" };
		return inboxPage(db, sub, data.view, data.cursor);
	});

export const getThread = createServerFn({ method: "GET" })
	.validator(z.object({ id: z.uuid() }))
	.handler(async ({ data }): Promise<ThreadDetail> => {
		const { sub } = await requireUserSub(getRequest());
		return getThreadDetail(pool.getDb(), sub, data.id);
	});

/** Send a Draft as written, or with the edited `body` (`draft.approve-edit-ignore`). */
export const approveDraft = createServerFn({ method: "POST" })
	.validator(z.object({ draftId, body: body.optional() }))
	.handler(async ({ data }): Promise<ApproveResult> => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		return approveDraftFor(
			pool.getDb(),
			sub,
			{ draftId: data.draftId, ...(data.body ? { body: data.body } : {}) },
			{ jobs: webJobs, source: sourceOf(request) },
		);
	});

export const ignoreDraft = createServerFn({ method: "POST" })
	.validator(z.object({ draftId }))
	.handler(async ({ data }) => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		return ignoreDraftFor(pool.getDb(), sub, data.draftId, sourceOf(request));
	});

/** Undo a Send inside its hold, or an Ignore. */
export const undoDraft = createServerFn({ method: "POST" })
	.validator(z.object({ draftId }))
	.handler(async ({ data }) => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		return undoDraftFor(pool.getDb(), sub, data.draftId, sourceOf(request));
	});

/** The Draft checklist for text being edited; the Floor and current pay stay on the server. */
export const checkDraft = createServerFn({ method: "POST" })
	.validator(z.object({ draftId, body: z.string().max(10_000) }))
	.handler(async ({ data }): Promise<DraftCheck[]> => {
		const { sub } = await requireUserSub(getRequest());
		return checkDraftText(pool.getDb(), sub, data.draftId, data.body);
	});

/** Cancel a scheduled Auto Probe: the Draft then waits for Approval (spec 002 `autoprobe.cancel`). */
export const cancelAutoProbe = createServerFn({ method: "POST" })
	.validator(z.object({ draftId }))
	.handler(async ({ data }): Promise<CancelAutoProbeResult> => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		return cancelAutoProbeFor(
			pool.getDb(),
			sub,
			data.draftId,
			sourceOf(request),
		);
	});

/** Draft reply or Decline (`draft.on-request`): queues `thread.draft`; `draft_open` while a Draft is open. */
export const requestDraft = createServerFn({ method: "POST" })
	.validator(z.object({ threadId: z.uuid(), kind: draftRequestKind }))
	.handler(async ({ data }): Promise<RequestDraftResult> => {
		const { user } = await requireUserSub(getRequest());
		return requestDraftFor(pool.getDb(), user, data, webJobs);
	});
