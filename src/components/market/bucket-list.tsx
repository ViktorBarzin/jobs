/**
 * Market Buckets as the Tide mock lays them out: a table on a desk, one card
 * per Market Bucket on a phone, then the hidden buckets with their reason.
 */

import { levelName } from "#/lib/levels";
import { locationName } from "#/lib/location";
import type { MarketBucketView, MoneyStats } from "#/lib/market";
import { formatMoney } from "#/lib/pay";

const PARTS = [
	{ key: "total", label: "Total" },
	{ key: "base", label: "Base" },
	{ key: "bonus", label: "Bonus" },
	{ key: "equity", label: "Equity" },
] as const;

/** At most this many hidden buckets are named; the rest are counted. */
const NAMED_HIDDEN = 6;

export interface BucketName {
	company: string;
	level: string;
	location: string;
}

export function bucketKey(bucket: BucketName): string {
	return `${bucket.company}|${bucket.level}|${bucket.location}`;
}

/** "Hudson River · Staff · London"; an unknown level says so. */
export function bucketTitle(bucket: BucketName): string {
	const level = bucket.level ? levelName(bucket.level) : "Level not stated";
	return `${bucket.company} · ${level} · ${locationName(bucket.location)}`;
}

function Money({
	label,
	stats,
	lead,
}: {
	label: string;
	stats: MoneyStats | null;
	lead: boolean;
}) {
	return (
		<div
			className={`min-w-0 ${lead ? "col-span-2 rounded-xl bg-muted p-3 lg:col-span-1 lg:rounded-none lg:bg-transparent lg:p-0" : ""}`}
			data-testid={`bucket-${label.toLowerCase()}`}
		>
			<span className="block text-[13px] text-muted-foreground lg:hidden">
				{label}
			</span>
			{stats ? (
				<>
					<b
						className={`my-0.5 block font-heading text-[19px] font-bold lg:mb-1.5 ${lead ? "text-primary" : ""}`}
					>
						{formatMoney(stats.median)}
					</b>
					<small className="block text-[13px] text-muted-foreground">
						{formatMoney(stats.min)} to {formatMoney(stats.max)}
					</small>
				</>
			) : (
				<small className="mt-1 block text-[13px] text-muted-foreground">
					not stated
				</small>
			)}
		</div>
	);
}

export function BucketList({ buckets }: { buckets: MarketBucketView[] }) {
	return (
		<div
			className="rounded-xl lg:bg-card lg:ring-1 ring-foreground/10"
			data-testid="market-buckets"
		>
			<div
				aria-hidden="true"
				className="hidden grid-cols-[1.55fr_repeat(4,1fr)] gap-2 border-border border-b px-3.5 py-3 text-[12px] text-muted-foreground lg:grid"
			>
				<span>Market Bucket</span>
				{PARTS.map((part) => (
					<span key={part.key}>{part.label}</span>
				))}
			</div>
			<ul>
				{buckets.map((bucket) => (
					<li
						key={bucketKey(bucket)}
						className="mb-3 grid grid-cols-2 gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 lg:mb-0 lg:ring-0 lg:grid-cols-[1.55fr_repeat(4,1fr)] lg:gap-2 lg:rounded-none lg:border-border lg:border-b lg:bg-transparent lg:px-3.5 lg:py-5 lg:last:border-b-0"
						data-testid="market-bucket"
					>
						<div className="col-span-2 min-w-0 lg:col-span-1">
							<b className="block font-heading text-[19px] font-bold">
								{bucket.company}
							</b>
							<span className="block">
								{bucket.level ? levelName(bucket.level) : "Level not stated"} ·{" "}
								{locationName(bucket.location)}
							</span>
							<small className="block text-[13px] text-muted-foreground">
								{bucket.points} Comp Points
							</small>
						</div>
						{PARTS.map((part) => (
							<Money
								key={part.key}
								label={part.label}
								stats={bucket[part.key]}
								lead={part.key === "total"}
							/>
						))}
					</li>
				))}
			</ul>
		</div>
	);
}

/** The buckets Jobs does not show, and why. */
export function HiddenNotice({
	hidden,
	hiddenSingleUser,
}: {
	hidden: BucketName[];
	hiddenSingleUser: number;
}) {
	if (hidden.length === 0 && hiddenSingleUser === 0) return null;
	const named = hidden.slice(0, NAMED_HIDDEN);
	const unnamed = hidden.length - named.length;
	return (
		<div
			className="my-4 space-y-1 text-muted-foreground"
			data-testid="market-hidden"
		>
			{hidden.length > 0 ? (
				<p>
					{named.map(bucketTitle).join(", ")}
					{unnamed > 0
						? ` and ${unnamed} more Market Bucket${unnamed === 1 ? "" : "s"}`
						: ""}{" "}
					hidden · fewer than 3 Comp Points
				</p>
			) : null}
			{hiddenSingleUser > 0 ? (
				<p>
					{hiddenSingleUser} {hidden.length > 0 ? "more " : ""}Market Bucket
					{hiddenSingleUser === 1 ? "" : "s"} hidden · Comp Points from only 1
					User
				</p>
			) : null}
		</div>
	);
}
