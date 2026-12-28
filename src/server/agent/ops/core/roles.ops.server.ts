/**
 * Place search, Roles, Job Source notices, Add company and the Market (spec 003
 * contracts/operations.md). Roles and the Market are shared; the only
 * per-User input is the caller's Profile, read by their `sub`. The inputs
 * restate roles.functions.ts and market.functions.ts, which declare them
 * inline.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { MAX_PLACE_QUERY, type PlaceView, placeId } from "#/lib/places";
import { loadMarket, type MarketPage } from "../../../comp/market.server";
import { searchPlaces } from "../../../places/places.server";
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
	placeAnswer,
	rolesPageAnswer,
	sourceNoticesAnswer,
	wire,
} from "./answers.server";

export const searchPlacesOperation = defineOperation({
	name: "search_places",
	method: "GET",
	path: "/places",
	scope: "read",
	summary:
		"Places whose name starts with q: cities over 15,000 people, countries, and remote work from a country or region; at most 8.",
	description:
		'Accents and case do not matter ("zur" finds Zürich); a name or country code equal to the query comes first ("ch" finds Switzerland), then Places whose own name starts with it, then the most populous; "Remote, <country>" Places come after the rest unless the query says remote. Use the ids in save_profile targetPlaces and list_roles locations. Places from GeoNames (CC BY 4.0).',
	webFunction: "searchPlaces",
	annotations: {},
	input: z.object({ q: z.string().max(MAX_PLACE_QUERY) }),
	output: answerOf<PlaceView[]>()(z.array(placeAnswer)),
	run: (ctx, input) => searchPlaces(ctx.db, input.q),
});

export const listRolesOperation = defineOperation({
	name: "list_roles",
	method: "GET",
	path: "/roles",
	scope: "read",
	summary:
		"Open Roles from every Job Source, ranked for the User's Profile, 50 a page.",
	description:
		"locations are Place ids (search_places); a Role matches when its location names one of them (a country takes its cities, a remote Place takes Roles open to a region that holds it). Without locations: the Profile's target Places. Repeat a query key for each value of a list, e.g. levels=senior&levels=staff; an empty locations= means every location.",
	webFunction: "listJobs",
	annotations: {},
	input: z.object({
		q: z.string().max(200).optional(),
		locations: z.array(placeId).max(20).optional(),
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
	searchPlacesOperation,
	listRolesOperation,
	listSourceNoticesOperation,
	addCompanyOperation,
	getMarketOperation,
] as const;
