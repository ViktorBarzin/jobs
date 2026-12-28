/**
 * Brief, Auto Probe and Setup Interview operations (spec 003
 * contracts/operations.md; spec 002 contracts). Owned by the Brief and
 * Setup Interview unit: each `run` calls the same `*.server.ts` function as
 * its web server function (`webFunction`), for the caller's `sub`; another
 * User's interview id is 404 `not_found`.
 */
import { z } from "zod";

import {
	autoProbeInput,
	briefInput,
	briefState,
	saveBriefResult,
	setAutoProbeResult,
} from "#/lib/brief";
import {
	answerRoundInput,
	InterviewView,
	interviewIdInput,
	interviewWriteResult,
	saveInterviewInput,
	saveInterviewResult,
	startInterviewResult,
} from "#/lib/interview";
import {
	abandonInterview,
	answerRound,
	getInterview,
	retryRound,
	saveInterview,
	startInterview,
} from "../../interview/interview.server";
import { getBrief, saveBrief, setAutoProbe } from "../../profile/brief.server";
import { type AnyOperation, defineOperation } from "../operation.server";

const none = z.object({});

export const getBriefOperation = defineOperation({
	name: "get_brief",
	method: "GET",
	path: "/brief",
	scope: "read",
	summary:
		"The Brief, the Auto Probe switch and cap, the time zone and today's Auto Probe count.",
	webFunction: "getBrief",
	annotations: {},
	input: none,
	output: briefState,
	run: (ctx) => getBrief(ctx.db, ctx.caller.sub, ctx.clock.now()),
});

export const saveBriefOperation = defineOperation({
	name: "save_brief",
	method: "PUT",
	path: "/brief",
	scope: "full",
	summary:
		"Save the Brief (at most 2,000 characters); an empty Brief clears it and switches Auto Probe off.",
	webFunction: "saveBrief",
	annotations: {},
	input: briefInput,
	output: saveBriefResult,
	run: (ctx, input) => saveBrief(ctx.db, ctx.caller.sub, input),
});

export const setAutoProbeOperation = defineOperation({
	name: "set_auto_probe",
	method: "PUT",
	path: "/auto-probe",
	scope: "full",
	summary:
		"Switch Auto Probe on or off and set its daily cap (1 to 50); on needs a Brief. Auto Probe sends model-written Probe Replies to Fit and Maybe threads after 1 hour; one that falls back to the template waits for Approval.",
	webFunction: "setAutoProbe",
	annotations: {},
	input: autoProbeInput,
	output: setAutoProbeResult,
	run: (ctx, input) =>
		setAutoProbe(ctx.db, ctx.caller.sub, input, ctx.clock.now()),
});

export const getInterviewOperation = defineOperation({
	name: "get_interview",
	method: "GET",
	path: "/interview",
	scope: "read",
	summary:
		"The open Setup Interview: its state, round, question cards or proposal; null when there is none.",
	webFunction: "getInterview",
	annotations: {},
	input: none,
	output: InterviewView.nullable(),
	run: (ctx) => getInterview(ctx.db, ctx.caller.sub),
});

export const startInterviewOperation = defineOperation({
	name: "start_interview",
	method: "POST",
	path: "/interview",
	scope: "full",
	summary:
		"Start a Setup Interview, or reuse the open one. Rounds take minutes; read them with get_interview.",
	webFunction: "startInterview",
	annotations: {},
	input: none,
	output: startInterviewResult,
	run: (ctx) => startInterview(ctx, ctx.caller.user),
});

export const answerInterviewOperation = defineOperation({
	name: "answer_interview",
	method: "POST",
	path: "/interview/{id}/answers",
	scope: "full",
	summary: "Answer the current round, one answer per question card.",
	webFunction: "answerRound",
	annotations: {},
	input: answerRoundInput,
	output: interviewWriteResult,
	run: (ctx, input) => answerRound(ctx, ctx.caller.sub, input),
});

export const retryInterviewOperation = defineOperation({
	name: "retry_interview",
	method: "POST",
	path: "/interview/{id}/retry",
	scope: "full",
	summary: "Retry a round that failed.",
	webFunction: "retryRound",
	annotations: {},
	input: interviewIdInput,
	output: interviewWriteResult,
	run: (ctx, input) => retryRound(ctx, ctx.caller.sub, input),
});

export const saveInterviewOperation = defineOperation({
	name: "save_interview",
	method: "POST",
	path: "/interview/{id}/save",
	scope: "full",
	summary: "Save the proposal, as edited: the Brief and the Profile changes.",
	description:
		"profile.probeTopics sets what the Probe Reply asks about. An own line that states a money amount or a number near the User's pay or Floor is refused with ok: false; nothing is saved and the interview stays proposed.",
	webFunction: "saveInterview",
	annotations: {},
	input: saveInterviewInput,
	output: saveInterviewResult,
	run: (ctx, input) => saveInterview(ctx.db, ctx.caller.sub, input),
});

export const abandonInterviewOperation = defineOperation({
	name: "abandon_interview",
	method: "DELETE",
	path: "/interview/{id}",
	scope: "full",
	summary: "Abandon the open Setup Interview.",
	webFunction: "abandonInterview",
	annotations: {},
	input: interviewIdInput,
	output: interviewWriteResult,
	run: (ctx, input) => abandonInterview(ctx.db, ctx.caller.sub, input),
});

export const briefOperations: readonly AnyOperation[] = [
	getBriefOperation,
	saveBriefOperation,
	setAutoProbeOperation,
	getInterviewOperation,
	startInterviewOperation,
	answerInterviewOperation,
	retryInterviewOperation,
	saveInterviewOperation,
	abandonInterviewOperation,
];
