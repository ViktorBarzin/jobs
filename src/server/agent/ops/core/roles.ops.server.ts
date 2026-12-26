/**
 * Roles, Job Source notices, Add company and the Market (spec 003
 * contracts/operations.md). Roles and the Market are shared; the only
 * per-User input is the caller's Profile, read by their `sub`. The inputs
 * restate roles.functions.ts and market.functions.ts, which declare them
 * inline.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { loadMarket, type MarketPage } from "../../../comp/market.server";
import {
	type AddCompanyResult,
	addCompanyBoard,
	listRolesFor,
	type RolesPage,
	type SourceNotice,
	sourceNotices,
} from "../../../roles/roles.server";
import { defineOperation } from "../../operation.server";
import {
	addCompanyAnswer,
	answerOf,
	marketAnswer,
	rolesPageAnswer,
	sourceNoticesAnswer,
	wire,
} from "./answers.server";

const bucket = z.string().min(1).max(32);

export const listRolesOperation = defineOperation({
	name: "list_roles",
	method: "GET",
	path: "/roles",
	scope: "read",
	summary:
		"Open Roles from every Job Source, ranked for the User's Profile, 50 a page.",
	description:
		"Without locations: the Profile's target locations plus remote Roles. Repeat a query key for each value of a list, e.g. levels=senior&levels=staff; an empty locations= means every location.",
	webFunction: "listJobs",
	annotations: {},
	input: z.object({
		q: z.string().max(200).optional(),
		locations: z.array(bucket).max(20).optional(),
		levels: z.array(z.enum(LEVEL_SLUGS)).max(7).optional(),
		remoteOnly: z.boolean().optional(),
		withPayOnly: z.boolean().optional(),
		cursor: z.string().max(20).optional(),
	}),
	output: answerOf<RolesPage>()(rolesPageAnswer),
	run: async (ctx, input) => {
		const { cursor, ...filter } = input;
		return wire(await listRolesFor(ctx.db, ctx.caller.sub, filter, cursor));
	},
});

export const listSourceNoticesOperation = defineOperation({
	name: "list_source_notices",
	method: "GET",
	path: "/roles/notices",
	scope: "read",
	summary:
		"Job Sources whose last runs were blocked or failed, and since when.",
	webFunction: "listSourceNotices",
	annotations: {},
	input: z.object({}),
	output: answerOf<SourceNotice[]>()(sourceNoticesAnswer),
	run: async (ctx) => wire(await sourceNotices(ctx.db)),
});

export const addCompanyOperation = defineOperation({
	name: "add_company",
	method: "POST",
	path: "/companies",
	scope: "full",
	summary:
		"Add a company by its Greenhouse, Lever or Ashby board URL; its Roles come with the next collect run.",
	webFunction: "addCompany",
	annotations: {},
	input: z.object({ boardUrl: z.string().trim().min(1).max(500) }),
	output: answerOf<AddCompanyResult>()(addCompanyAnswer),
	run: async (ctx, input) =>
		wire(await addCompanyBoard(ctx.db, ctx.caller.sub, input.boardUrl, null)),
});

export const getMarketOperation = defineOperation({
	name: "get_market",
	method: "GET",
	path: "/market",
	scope: "read",
	summary:
		"Market Buckets in GBP by company, level and location; buckets under 3 Comp Points are hidden.",
	webFunction: "getMarket",
	annotations: {},
	input: z.object({
		company: z.string().min(1).max(200).optional(),
		level: z.string().max(32).optional(),
		location: z.string().min(1).max(32).optional(),
	}),
	output: answerOf<MarketPage>()(marketAnswer),
	run: (ctx, input) => loadMarket(ctx.db, input),
});

export const roleOperations = [
	listRolesOperation,
	listSourceNoticesOperation,
	addCompanyOperation,
	getMarketOperation,
] as const;
