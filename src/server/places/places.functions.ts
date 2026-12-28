/**
 * Place search for the target-location field (`profile.location-search`,
 * contracts/server-functions.md). Places are shared, so any member may
 * search; the answer is at most 8 Places.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { MAX_PLACE_QUERY, type PlaceView } from "#/lib/places";
import { pool } from "../db.server";
import { requireUserSub } from "../me.server";
import { searchPlaces as search } from "./places.server";

export const searchPlaces = createServerFn({ method: "GET" })
	.validator(z.object({ q: z.string().max(MAX_PLACE_QUERY) }))
	.handler(async ({ data }): Promise<PlaceView[]> => {
		await requireUserSub(getRequest());
		return search(pool.getDb(), data.q);
	});
