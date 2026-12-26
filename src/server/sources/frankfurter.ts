/**
 * Frankfurter's ECB rates for `fx.refresh` (`market.fx-gbp`), as job-hunter's
 * `fx.py` read them: `?base=GBP` gives "1 GBP = X units", stored inverted as
 * `fx_rates.gbp_rate`, GBP per 1 unit, rounded to the column's 8 places.
 */
import { obj, toNumber } from "./types";

export function frankfurterUrl(day: string): string {
	return `https://api.frankfurter.dev/v1/${day}?base=GBP`;
}

export function parseFrankfurter(
	payload: unknown,
): { currency: string; gbpRate: number }[] {
	const out = [{ currency: "GBP", gbpRate: 1 }];
	for (const [currency, raw] of Object.entries(obj(obj(payload).rates))) {
		const rate = toNumber(raw);
		if (!rate || !/^[A-Z]{3}$/.test(currency) || currency === "GBP") continue;
		out.push({ currency, gbpRate: Math.round((1 / rate) * 1e8) / 1e8 });
	}
	return out;
}
