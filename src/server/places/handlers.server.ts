/**
 * `roles.match-places` (contracts/jobs.md): matches every Role whose
 * `place_ids` is null (`jobs.place-match`). Scheduled every 10 minutes, so
 * the Roles a migration resets are matched soon after a deploy; a run with
 * nothing to match reads one empty page.
 */
import type { Handlers, PlacesQueue } from "../jobs/types";
import { matchUnmatchedRoles } from "./match.server";

export function createPlacesHandlers(): Handlers<PlacesQueue> {
	return {
		"roles.match-places": async (_data, { db }) => {
			await matchUnmatchedRoles(db);
		},
	};
}
