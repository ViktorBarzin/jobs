/**
 * Setup Interview server functions (spec 002 contracts/interview.md). Each
 * reads and writes only the caller's interview; another User's id is 404.
 * Safe to import from components: Start replaces the handlers with RPC
 * stubs in the client bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import {
	answerRoundInput,
	type InterviewView,
	type InterviewWriteResult,
	interviewIdInput,
	type SaveInterviewResult,
	type StartInterviewResult,
	saveInterviewInput,
} from "#/lib/interview";
import { pool } from "../db.server";
import { webJobs } from "../jobs/send.server";
import { requireUserSub } from "../me.server";
import {
	abandonInterview as abandon,
	answerRound as answer,
	getInterview as load,
	retryRound as retry,
	saveInterview as save,
	startInterview as start,
} from "./interview.server";

/** The open interview, or null. */
export const getInterview = createServerFn({ method: "GET" }).handler(
	async (): Promise<InterviewView | null> => {
		const { sub } = await requireUserSub(getRequest());
		return load(pool.getDb(), sub);
	},
);

export const startInterview = createServerFn({ method: "POST" }).handler(
	async (): Promise<StartInterviewResult> => {
		const { user } = await requireUserSub(getRequest());
		return start({ db: pool.getDb(), jobs: webJobs }, user);
	},
);

export const answerRound = createServerFn({ method: "POST" })
	.validator(answerRoundInput)
	.handler(async ({ data }): Promise<InterviewWriteResult> => {
		const { sub } = await requireUserSub(getRequest());
		return answer({ db: pool.getDb(), jobs: webJobs }, sub, data);
	});

export const retryRound = createServerFn({ method: "POST" })
	.validator(interviewIdInput)
	.handler(async ({ data }): Promise<InterviewWriteResult> => {
		const { sub } = await requireUserSub(getRequest());
		return retry({ db: pool.getDb(), jobs: webJobs }, sub, data);
	});

export const saveInterview = createServerFn({ method: "POST" })
	.validator(saveInterviewInput)
	.handler(async ({ data }): Promise<SaveInterviewResult> => {
		const { sub } = await requireUserSub(getRequest());
		return save(pool.getDb(), sub, data);
	});

export const abandonInterview = createServerFn({ method: "POST" })
	.validator(interviewIdInput)
	.handler(async ({ data }): Promise<InterviewWriteResult> => {
		const { sub } = await requireUserSub(getRequest());
		return abandon(pool.getDb(), sub, data);
	});
