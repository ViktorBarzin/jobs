/** `digest.run` and `digest.send` (contracts/jobs.md). */
import { publicBaseUrl } from "../env.server";
import type { DigestQueue, Handlers } from "../jobs/types";
import { fanOutDigest, sendDigest } from "./digest.server";

export function createDigestHandlers(): Handlers<DigestQueue> {
	return {
		"digest.run": async (_data, deps) => {
			await fanOutDigest(deps.db, deps.send, deps.clock.now());
		},
		"digest.send": async ({ userSub, day }, deps) => {
			const baseUrl = publicBaseUrl();
			if (baseUrl === null)
				throw new Error("PUBLIC_ORIGINS must be set for the Digest's links");
			await sendDigest(
				{
					db: deps.db,
					roles: deps.roles,
					noreply: deps.externals.noreply,
					now: deps.clock.now(),
					baseUrl,
				},
				userSub,
				day,
			);
		},
	};
}
