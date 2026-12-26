/**
 * CompSeam and MarketSeam (src/server/seams.ts), composed by the worker's
 * registry: Comp Points from recruiter mail and the Market Buckets of one
 * company (research R9).
 */
import type { CompSeam, MarketSeam } from "../seams";
import { bucketsForCompany } from "./market.server";
import { recordFromStatedPay } from "./points.server";

export function createCompSeam(): CompSeam {
	return { recordFromStatedPay };
}

export function createMarketSeam(): MarketSeam {
	return { bucketsForCompany };
}
