/**
 * The drafts unit's jobs (contracts/jobs.md): `thread.process` extracts
 * fields, records Comp Points and makes a Draft; `thread.draft` makes the
 * Draft the User asked for (`draft.on-request`); `draft.send` sends an
 * approved Draft in its thread; `draft.reconcile` settles Drafts stuck in
 * `sending`, runs lost Auto Probes again (`recoverLostAutoProbes`) and
 * sends `thread.process` again for threads a run left
 * `pending` (`llm.stop-on-auth-error`: the stop lasts for one run).
 */
import { getLogger } from "@viktorbarzin/log";

import type { DraftsQueue, Handlers } from "../jobs/types";
import { recoverLostAutoProbes } from "./auto-probe.server";
import { draftOnRequest } from "./on-request.server";
import { processThread, requeueUnprocessed } from "./process.server";
import { reconcileDrafts, sendDraft } from "./send.server";

const log = getLogger("jobs.drafts");

export function createDraftsHandlers(): Handlers<DraftsQueue> {
	return {
		"thread.process": async (data, deps) => {
			const outcome = await processThread(deps, data);
			log.info("thread processed", {
				thread_id: data.threadId,
				outcome: outcome.kind,
				...(outcome.kind === "done"
					? { draft: outcome.draft?.kind ?? "none" }
					: {}),
			});
		},
		"thread.draft": async (data, deps) => {
			const outcome = await draftOnRequest(deps, data);
			log.info("draft on request", {
				thread_id: data.threadId,
				asked: data.kind,
				outcome: outcome.kind,
				...(outcome.kind === "done" ? { draft: outcome.draft.kind } : {}),
			});
		},
		"draft.send": async (data, deps) => {
			const outcome = await sendDraft(deps, data.draftId);
			log.info("draft send", { draft_id: data.draftId, outcome });
		},
		"draft.reconcile": async (_data, deps) => {
			const tally = await reconcileDrafts(deps);
			if (tally.sent + tally.failed + tally.unsettled > 0)
				log.info("drafts reconciled", tally);
			const autoProbes = await recoverLostAutoProbes(deps);
			if (autoProbes.sent + autoProbes.held + autoProbes.failed > 0)
				log.info("lost auto probes run again", autoProbes);
			const requeued = await requeueUnprocessed(deps);
			if (requeued > 0)
				log.info("threads sent to thread.process again", { requeued });
		},
	};
}
