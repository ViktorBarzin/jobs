/**
 * Realtime publishing inside the writer's transaction (constitution,
 * "Writes notify inside their transaction"): the NOTIFY fires at COMMIT, so
 * a rolled-back write tells no one. Works with the web pool's transactions
 * and the worker's Drizzle transactions alike. Payloads name query keys
 * from src/lib/query-keys.ts, never data.
 */
import type { SQLWrapper } from "drizzle-orm";

import { realtime } from "./realtime.server";

/** A Drizzle transaction, web or worker. */
export interface TxLike {
	execute(query: SQLWrapper): Promise<unknown>;
}

export type QueryKey = ReadonlyArray<string | number>;

/**
 * Every open tab of one User. `source` is the tab that wrote (its
 * x-client-id), so that tab skips its own event; null from the worker.
 */
export async function publishToUser(
	tx: TxLike,
	sub: string,
	keys: readonly QueryKey[],
	source: string | null = null,
): Promise<void> {
	await realtime.publishInTx(tx, sub, { type: "invalidate", keys, source });
}

/** Every open tab of every User: shared data (Roles, Market). */
export async function publishShared(
	tx: TxLike,
	keys: readonly QueryKey[],
	source: string | null = null,
): Promise<void> {
	await realtime.publishInTx(tx, null, { type: "invalidate", keys, source });
}
