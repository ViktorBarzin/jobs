/**
 * The Market (research R9): Comp Points grouped by company, level and
 * location, converted to GBP at each point's date (`market.fx-gbp`), in one
 * SQL statement. A Market Bucket shows at 3 eligible Comp Points; a point
 * from recruiter mail is eligible only when the bucket's `user_count` is 2
 * or more, a Job Source point always (`market.k-threshold` as built).
 *
 * What leaves this module holds no Recruiter Thread, recruiter or User
 * field, by type (`access.own-data-only`).
 */
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import type { MarketBucketView, MoneyStats } from "#/lib/market";
import type { Db, Tx } from "../db.server";
import { FX_LOOKBACK_DAYS } from "../fx.server";

/** Eligible Comp Points a Market Bucket needs to show. */
export const MIN_POINTS = 3;
/** Distinct Users whose recruiter mail must be in a bucket before it counts. */
export const MIN_USERS = 2;
/** Comp Points last seen longer ago than this leave the Market. */
export const MARKET_MONTHS = 24;

export interface MarketFilters {
	companyId?: number;
	/** A company slug or display name, any case. */
	company?: string;
	/** A level slug, or "" for unknown. */
	level?: string;
	location?: string;
}

/** A bucket the Market does not show, named because its data is not one User's alone. */
export interface HiddenMarketBucket {
	company: string;
	level: string;
	location: string;
}

export interface MarketPage {
	/** Shown: 3 or more eligible Comp Points. */
	buckets: MarketBucketView[];
	/** Hidden for fewer than 3 eligible Comp Points. */
	hidden: HiddenMarketBucket[];
	/**
	 * Hidden buckets whose only data is one User's recruiter mail: counted,
	 * never named, so the Market does not say who heard from which company.
	 * Always 0 under a filter, where the count would name the bucket.
	 */
	hiddenSingleUser: number;
}

const amount = z.coerce.number().nullable();
/** A row of the Market statement; Bun's driver hands raw rows back untyped. */
const bucketRow = z.object({
	company: z.string(),
	level: z.string(),
	location: z.string(),
	points: z.coerce.number(),
	source_points: z.coerce.number(),
	user_count: z.coerce.number(),
	base_median: amount,
	base_min: amount,
	base_max: amount,
	bonus_median: amount,
	bonus_min: amount,
	bonus_max: amount,
	equity_median: amount,
	equity_min: amount,
	equity_max: amount,
	total_median: amount,
	total_min: amount,
	total_max: amount,
});
type BucketRow = z.infer<typeof bucketRow>;

/** The midpoint of a stated range in GBP; null when neither end is stated. */
function mid(min: string, max: string): SQL {
	return sql.raw(
		`(coalesce(cp.${min}, cp.${max}) + coalesce(cp.${max}, cp.${min}))::float8 / 2 * rate.gbp`,
	);
}

function stats(part: "base" | "bonus" | "equity" | "total"): SQL {
	const col = `${part}_gbp`;
	return sql.raw(
		`percentile_cont(0.5) within group (order by ${col}) filter (where eligible) as ${part}_median,
		 min(${col}) filter (where eligible) as ${part}_min,
		 max(${col}) filter (where eligible) as ${part}_max`,
	);
}

function filtersSql(filters: MarketFilters): SQL {
	const parts: SQL[] = [];
	if (filters.companyId !== undefined)
		parts.push(sql`and c.id = ${filters.companyId}`);
	if (filters.company !== undefined)
		parts.push(
			sql`and (c.slug = ${filters.company} or lower(c.display_name) = lower(${filters.company}))`,
		);
	if (filters.level !== undefined)
		parts.push(sql`and s.level = ${filters.level}`);
	if (filters.location !== undefined)
		parts.push(sql`and s.location_bucket = ${filters.location}`);
	return sql.join(parts, sql` `);
}

function money(
	median: number | null,
	min: number | null,
	max: number | null,
): MoneyStats | null {
	if (median === null || min === null || max === null) return null;
	return {
		median: Math.round(median),
		min: Math.round(min),
		max: Math.round(max),
	};
}

function toView(row: BucketRow): MarketBucketView {
	return {
		company: row.company,
		level: row.level,
		location: row.location,
		points: row.points,
		base: money(row.base_median, row.base_min, row.base_max),
		bonus: money(row.bonus_median, row.bonus_min, row.bonus_max),
		equity: money(row.equity_median, row.equity_min, row.equity_max),
		total: money(row.total_median, row.total_min, row.total_max),
	};
}

/** Every Market Bucket with Comp Points, shown or hidden, in one statement. */
async function bucketRows(
	db: Db | Tx,
	filters: MarketFilters,
): Promise<BucketRow[]> {
	const rows = await db.execute(sql`
		with pts as (
			select cp.company_id,
			       coalesce(cp.level, '') as level,
			       cp.location_bucket,
			       cp.origin,
			       ${mid("base_min", "base_max")} as base_gbp,
			       ${mid("bonus_min", "bonus_max")} as bonus_gbp,
			       ${mid("equity_min", "equity_max")} as equity_gbp,
			       coalesce(
			         ${mid("total_min", "total_max")},
			         ${mid("base_min", "base_max")}
			           + coalesce(${mid("bonus_min", "bonus_max")}, 0)
			           + coalesce(${mid("equity_min", "equity_max")}, 0)
			       ) as total_gbp
			from comp_points cp
			cross join lateral (
				select case when cp.currency = 'GBP' then 1::float8 else (
					select f.gbp_rate::float8 from fx_rates f
					where f.currency = cp.currency
					  and f.date <= cp.observed_on
					  and f.date >= cp.observed_on - ${FX_LOOKBACK_DAYS}::int
					order by f.date desc
					limit 1
				) end as gbp
			) rate
			where cp.last_seen_on >= current_date - make_interval(months => ${MARKET_MONTHS}::int)
			  and rate.gbp is not null
		),
		scored as (
			select p.*,
			       coalesce(b.user_count, 0) as user_count,
			       (p.origin = 'job_source' or coalesce(b.user_count, 0) >= ${MIN_USERS}::int) as eligible
			from pts p
			left join market_buckets b
			  on b.company_id = p.company_id
			 and b.level = p.level
			 and b.location_bucket = p.location_bucket
		)
		select c.display_name as company,
		       s.level,
		       s.location_bucket as location,
		       (count(*) filter (where eligible))::int as points,
		       (count(*) filter (where s.origin = 'job_source'))::int as source_points,
		       max(s.user_count)::int as user_count,
		       ${stats("base")},
		       ${stats("bonus")},
		       ${stats("equity")},
		       ${stats("total")}
		from scored s
		join companies c on c.id = s.company_id
		left join levels l on l.slug = s.level
		where true ${filtersSql(filters)}
		group by c.id, c.display_name, s.level, l.rank, s.location_bucket
		order by c.display_name, l.rank nulls last, s.location_bucket
	`);
	return z.array(bucketRow).parse(rows);
}

/** The Market: shown buckets, named hidden buckets, and a count of single-User ones. */
export async function loadMarket(
	db: Db | Tx,
	filters: MarketFilters = {},
): Promise<MarketPage> {
	const rows = await bucketRows(db, filters);
	const filtered = Object.values(filters).some((v) => v !== undefined);
	const page: MarketPage = { buckets: [], hidden: [], hiddenSingleUser: 0 };
	for (const row of rows) {
		if (row.points >= MIN_POINTS) page.buckets.push(toView(row));
		else if (row.source_points > 0 || row.user_count >= MIN_USERS)
			page.hidden.push({
				company: row.company,
				level: row.level,
				location: row.location,
			});
		else if (!filtered) page.hiddenSingleUser += 1;
	}
	return page;
}

/** The Market Buckets Jobs shows for one company (MarketSeam). */
export async function bucketsForCompany(
	db: Db | Tx,
	companyId: number,
): Promise<MarketBucketView[]> {
	return (await loadMarket(db, { companyId })).buckets;
}
