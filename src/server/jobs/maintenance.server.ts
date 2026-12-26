/**
 * `maintenance.sweep` (contracts/jobs.md): deletes expired `oauth_states`,
 * `llm_usage` rows older than 90 days and `api_rate_counts` rows over an
 * hour old (spec 003 data-model.md).
 */
import { lt } from "drizzle-orm";

import { apiRateCounts, llmUsage, oauthStates } from "../db/schema.server";
import type { Handlers, MaintenanceQueue } from "./types";

export const LLM_USAGE_KEEP_DAYS = 90;
export const RATE_COUNT_KEEP_MS = 60 * 60 * 1000;

export function createMaintenanceHandlers(): Handlers<MaintenanceQueue> {
	return {
		"maintenance.sweep": async (_data, { db, clock }) => {
			const now = clock.now();
			await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));
			const cutoff = new Date(
				now.getTime() - LLM_USAGE_KEEP_DAYS * 24 * 60 * 60 * 1000,
			);
			await db.delete(llmUsage).where(lt(llmUsage.at, cutoff));
			await db
				.delete(apiRateCounts)
				.where(
					lt(
						apiRateCounts.minute,
						new Date(now.getTime() - RATE_COUNT_KEEP_MS),
					),
				);
		},
	};
}
