/**
 * The Market Bucket as `getMarket` returns it (contracts/server-functions.md):
 * GBP figures for one company, level and location. By type it holds no
 * Recruiter Thread, recruiter or User field (`access.own-data-only`).
 */
export interface MoneyStats {
	median: number;
	min: number;
	max: number;
}

export interface MarketBucketView {
	company: string;
	/** A level slug, or "" when unknown. */
	level: string;
	location: string;
	/** Eligible Comp Points in the bucket (3 or more, research R9). */
	points: number;
	base: MoneyStats | null;
	bonus: MoneyStats | null;
	equity: MoneyStats | null;
	total: MoneyStats | null;
}
