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
			className={`min-w-0 ${lead ? "col-span-2 rounded-card bg-wash p-3 desk:col-span-1 desk:rounded-none desk:bg-transparent desk:p-0" : ""}`}
			data-testid={`bucket-${label.toLowerCase()}`}
		>
			<span className="block text-[13px] text-mut desk:hidden">{label}</span>
			{stats ? (
				<>
					<b
						className={`my-0.5 block font-head text-[19px] font-bold desk:mb-1.5 ${lead ? "text-a" : ""}`}
					>
						{formatMoney(stats.median)}
					</b>
					<small className="block text-[13px] text-mut">
						{formatMoney(stats.min)} to {formatMoney(stats.max)}
					</small>
				</>
			) : (
				<small className="mt-1 block text-[13px] text-mut">not stated</small>
			)}
		</div>
	);
}

export function BucketList({ buckets }: { buckets: MarketBucketView[] }) {
	return (
		<div
			className="rounded-card desk:bg-paper desk:shadow-[0_6px_24px_#0f467309]"
			data-testid="market-buckets"
		>
			<div
				aria-hidden="true"
				className="hidden grid-cols-[1.55fr_repeat(4,1fr)] gap-2 border-line border-b px-3.5 py-3 text-[12px] text-mut desk:grid"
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
						className="mb-3 grid grid-cols-2 gap-3 rounded-card bg-paper p-4 desk:mb-0 desk:grid-cols-[1.55fr_repeat(4,1fr)] desk:gap-2 desk:rounded-none desk:border-line desk:border-b desk:bg-transparent desk:px-3.5 desk:py-5 desk:last:border-b-0"
						data-testid="market-bucket"
					>
						<div className="col-span-2 min-w-0 desk:col-span-1">
							<b className="block font-head text-[19px] font-bold">
								{bucket.company}
							</b>
							<span className="block">
								{bucket.level ? levelName(bucket.level) : "Level not stated"} ·{" "}
								{locationName(bucket.location)}
							</span>
							<small className="block text-[13px] text-mut">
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
		<div className="my-4 space-y-1 text-mut" data-testid="market-hidden">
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
