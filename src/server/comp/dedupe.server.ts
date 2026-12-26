/**
 * The dedupe key of a Comp Point from recruiter mail (research R9,
 * `market.dedupe-bands`): sha256 over company, level, location bucket,
 * currency and the 8 amounts, each rounded to the nearest 1,000 in the
 * original currency, null as empty. The same band seen by several Users is
 * one Comp Point.
 */
import { createHash } from "node:crypto";

import type { PayRange, StatedPay } from "#/lib/pay";

export interface DedupeInput {
	companyId: number;
	/** A level slug, or null when unknown. */
	level: string | null;
	locationBucket: string;
	/** ISO 4217, upper case. */
	currency: string;
	pay: Pick<StatedPay, "base" | "bonus" | "equity" | "total">;
}

function rounded(amount: number | null): string {
	return amount === null ? "" : String(Math.round(amount / 1000) * 1000);
}

function ends(range: PayRange | null): [string, string] {
	return [rounded(range?.min ?? null), rounded(range?.max ?? null)];
}

/** 64 lowercase hex characters. */
export function compPointDedupeKey(input: DedupeInput): string {
	const parts = [
		String(input.companyId),
		input.level ?? "",
		input.locationBucket,
		input.currency.toUpperCase(),
		...ends(input.pay.base),
		...ends(input.pay.bonus),
		...ends(input.pay.equity),
		...ends(input.pay.total),
	];
	return createHash("sha256").update(parts.join("|")).digest("hex");
}
