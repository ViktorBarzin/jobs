/**
 * GBP conversion at a date (`market.fx-gbp`, research R9): the latest
 * `fx_rates` row on or before the date, up to 7 days back. A missing rate is
 * null, never 1, so an unconverted amount is never shown as pounds.
 */
import { and, desc, eq, gte, lte } from "drizzle-orm";

import { fxRates } from "./db/schema.server";
import type { Db, Tx } from "./db.server";

/** How far back a rate may come from. */
export const FX_LOOKBACK_DAYS = 7;

function isoDay(date: string | Date): string {
	return typeof date === "string"
		? date.slice(0, 10)
		: date.toISOString().slice(0, 10);
}

function daysBefore(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() - days);
	return date.toISOString().slice(0, 10);
}

/** GBP per 1 unit of `currency` on `date`; 1 for GBP; null when no rate is near enough. */
export async function gbpRate(
	db: Db | Tx,
	currency: string,
	date: string | Date,
): Promise<number | null> {
	const code = currency.toUpperCase();
	if (code === "GBP") return 1;
	const day = isoDay(date);
	const [row] = await db
		.select({ rate: fxRates.gbpRate })
		.from(fxRates)
		.where(
			and(
				eq(fxRates.currency, code),
				lte(fxRates.date, day),
				gte(fxRates.date, daysBefore(day, FX_LOOKBACK_DAYS)),
			),
		)
		.orderBy(desc(fxRates.date))
		.limit(1);
	return row ? row.rate : null;
}

/** `amount` in GBP at `date`, or null when the rate is missing. */
export async function toGbp(
	db: Db | Tx,
	amount: number,
	currency: string,
	date: string | Date,
): Promise<number | null> {
	const rate = await gbpRate(db, currency, date);
	return rate === null ? null : Math.round(amount * rate * 100) / 100;
}
