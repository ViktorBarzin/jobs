/**
 * The caller's own Floor, for "Show my Floor" on the Market screen
 * (`profile.floor-private`): read by `sub` from that User's Profile and
 * nothing else, so no other User's Floor can come back.
 */
import { eq } from "drizzle-orm";

import { profiles } from "../db/schema.server";
import type { Db, Tx } from "../db.server";

export interface MyFloor {
	/** Yearly GBP, or null when the Profile has none. */
	floorGbp: number | null;
}

export async function loadMyFloor(db: Db | Tx, sub: string): Promise<MyFloor> {
	const [row] = await db
		.select({ floorGbp: profiles.floorGbp })
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	return { floorGbp: row?.floorGbp ?? null };
}
