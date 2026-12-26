/**
 * Roles server functions (contracts/server-functions.md, "Roles and
 * Market"): `listJobs`, `addCompany`, and `listSourceNotices` for the
 * blocked Job Source line under the list. Roles are shared, so the only
 * per-User input is the caller's Profile, read by their `sub`.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { pool } from "../db.server";
import { requireUserSub } from "../me.server";
import {
	type AddCompanyResult,
	addCompanyBoard,
	listRolesFor,
	type RolesPage,
	type SourceNotice,
	sourceNotices,
} from "./roles.server";

export type {
	AddCompanyResult,
	RolePay,
	RolesPage,
	RoleView,
	SourceNotice,
} from "./roles.server";

const bucket = z.string().min(1).max(32);

export const listJobs = createServerFn({ method: "GET" })
	.validator(
		z.object({
			q: z.string().max(200).optional(),
			/** Omitted: the Profile's target locations plus remote Roles; empty: every location. */
			locations: z.array(bucket).max(20).optional(),
			levels: z.array(z.enum(LEVEL_SLUGS)).max(7).optional(),
			remoteOnly: z.boolean().optional(),
			withPayOnly: z.boolean().optional(),
			cursor: z.string().max(20).optional(),
		}),
	)
	.handler(async ({ data }): Promise<RolesPage> => {
		const { sub } = await requireUserSub(getRequest());
		const { cursor, ...filter } = data;
		return listRolesFor(pool.getDb(), sub, filter, cursor);
	});

export const addCompany = createServerFn({ method: "POST" })
	.validator(z.object({ boardUrl: z.string().trim().min(1).max(500) }))
	.handler(async ({ data }): Promise<AddCompanyResult> => {
		const request = getRequest();
		const { sub } = await requireUserSub(request);
		return addCompanyBoard(
			pool.getDb(),
			sub,
			data.boardUrl,
			request.headers.get("x-client-id"),
		);
	});

export const listSourceNotices = createServerFn({ method: "GET" }).handler(
	async (): Promise<SourceNotice[]> => {
		await requireUserSub(getRequest());
		return sourceNotices(pool.getDb());
	},
);
