/**
 * The Setup Interview worker (spec 002 contracts/interview.md, queue
 * `interview.round`): one `json()` call, purpose `interview`, on the User's
 * LLM back end, then the next round (`asking`), the proposal (`proposed`)
 * or `failed`. The Admin's call goes through the house model queue.
 */
import type { Handlers, InterviewQueue } from "../jobs/types";
import { runInterviewRound } from "./interview.server";

export function createInterviewHandlers(): Handlers<InterviewQueue> {
	return {
		"interview.round": async ({ interviewId }, deps) => {
			await runInterviewRound(
				{ db: deps.db, llm: deps.externals.llm },
				interviewId,
			);
		},
	};
}
