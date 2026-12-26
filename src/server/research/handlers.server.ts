/** `research.run` (contracts/jobs.md): one LLM call per Company Research request. */
import type { Handlers, ResearchQueue } from "../jobs/types";
import { runResearch } from "./research.server";

export function createResearchHandlers(): Handlers<ResearchQueue> {
	return {
		"research.run": async ({ researchId }, deps) => {
			await runResearch(
				{
					db: deps.db,
					llm: deps.externals.llm,
					market: deps.market,
					now: deps.clock.now(),
				},
				researchId,
			);
		},
	};
}
