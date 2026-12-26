/**
 * Brief and Auto Probe server functions (spec 002 contracts/auto-probe.md).
 * Each reads and writes only the caller's row. Safe to import from
 * components: Start replaces the handlers with RPC stubs in the client
 * bundle.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import {
	autoProbeInput,
	type BriefState,
	briefInput,
	type SaveBriefResult,
	type SetAutoProbeResult,
} from "#/lib/brief";
import { pool } from "../db.server";
import { externals } from "../externals/index.server";
import { requireUserSub } from "../me.server";
import {
	getBrief as loadBrief,
	saveBrief as save,
	setAutoProbe as setSwitch,
} from "./brief.server";

export const getBrief = createServerFn({ method: "GET" }).handler(
	async (): Promise<BriefState> => {
		const { sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		return loadBrief(db, sub, externals(db).clock.now());
	},
);

export const saveBrief = createServerFn({ method: "POST" })
	.validator(briefInput)
	.handler(async ({ data }): Promise<SaveBriefResult> => {
		const { sub } = await requireUserSub(getRequest());
		return save(pool.getDb(), sub, data);
	});

export const setAutoProbe = createServerFn({ method: "POST" })
	.validator(autoProbeInput)
	.handler(async ({ data }): Promise<SetAutoProbeResult> => {
		const { sub } = await requireUserSub(getRequest());
		const db = pool.getDb();
		return setSwitch(db, sub, data, externals(db).clock.now());
	});
