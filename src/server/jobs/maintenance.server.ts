/**
 * `maintenance.sweep` (contracts/jobs.md): deletes expired `oauth_states`
 * and `llm_usage` rows older than 90 days.
 */
import { lt } from "drizzle-orm";

import { llmUsage, oauthStates } from "../db/schema.server";
import type { Handlers, MaintenanceQueue } from "./types";

export const LLM_USAGE_KEEP_DAYS = 90;

export function createMaintenanceHandlers(): Handlers<MaintenanceQueue> {
	return {
		"maintenance.sweep": async (_data, { db, clock }) => {
			const now = clock.now();
			await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));
			const cutoff = new Date(
				now.getTime() - LLM_USAGE_KEEP_DAYS * 24 * 60 * 60 * 1000,
			);
			await db.delete(llmUsage).where(lt(llmUsage.at, cutoff));
		},
	};
}
