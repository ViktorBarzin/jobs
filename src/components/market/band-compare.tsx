/**
 * Compare one recruiter's band against a Market Bucket, as in the Tide mock:
 * a track with the bucket's range, its median and the band. The Floor stays
 * off the page until "Show my Floor": before that nothing about it is
 * fetched or drawn, no marker and no "under your Floor" (`profile.floor-private`).
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { Input } from "#/components/ui/input";
import type { MarketBucketView } from "#/lib/market";
import { formatMoney, formatRange } from "#/lib/pay";
import { profileKeys } from "#/lib/query-keys";
import { getMyFloor } from "#/server/comp/floor.functions";
import { bucketKey, bucketTitle } from "./bucket-list";
import { parseThousands, trackScale } from "./track";

export type ComparePart = "total" | "base";

export interface CompareStart {
	bucketKey: string | null;
	/** GBP, yearly. */
	min: number | null;
	max: number | null;
}

/** Under profileKeys.all, so a Profile save refreshes it. */
const floorKey = [...profileKeys.all, "floor"] as const;

function thousands(value: number | null): string {
	return value === null ? "" : String(value / 1000);
}

export function BandCompare({
	buckets,
	start,
}: {
	buckets: MarketBucketView[];
	start: CompareStart;
}) {
	const ids = useId();
	const [selected, setSelected] = useState(() => {
		const wanted = start.bucketKey?.toLowerCase();
		const match = buckets.find((b) => bucketKey(b).toLowerCase() === wanted);
		return match ? bucketKey(match) : null;
	});
	const [part, setPart] = useState<ComparePart>("total");
	const [minText, setMinText] = useState(thousands(start.min));
	const [maxText, setMaxText] = useState(thousands(start.max));
	const [revealed, setRevealed] = useState(false);
	const floor = useQuery({
		queryKey: floorKey,
		queryFn: () => getMyFloor(),
		enabled: revealed,
	});

	const bucket =
		buckets.find((b) => bucketKey(b) === selected) ?? buckets[0] ?? null;
	if (!bucket) return null;
	const stats = bucket[part];
	const bandMin = parseThousands(minText);
	const bandMax = parseThousands(maxText);
	const band =
		bandMin !== null || bandMax !== null
			? { min: bandMin ?? bandMax ?? 0, max: bandMax ?? bandMin ?? 0 }
			: null;
	const floorGbp = revealed ? (floor.data?.floorGbp ?? null) : null;
	const scale = trackScale([
		...(stats ? [stats.min, stats.max, stats.median] : []),
		...(band ? [band.min, band.max] : []),
		...(floorGbp !== null ? [floorGbp] : []),
	]);
	const span = (lo: number, hi: number) => ({
		left: `${scale.pct(Math.min(lo, hi))}%`,
		width: `${Math.max(scale.pct(Math.max(lo, hi)) - scale.pct(Math.min(lo, hi)), 0.8)}%`,
	});

	return (
		<Card className="mb-5 p-4 desk:px-6 desk:py-5" data-testid="market-compare">
			<div className="flex flex-wrap items-center justify-between gap-2 desk:gap-3.5">
				<h2
					className="text-[18px] desk:text-[21px]"
					data-testid="compare-title"
				>
					{bucketTitle(bucket)}
				</h2>
				<div className="flex items-center gap-3">
					<small className="text-[13px] text-mut">Floor · private</small>
					<button
						type="button"
						className="rounded-card border border-line bg-paper px-4 py-2.5 font-semibold hover:text-a hover:shadow-[inset_0_0_0_1px_var(--a)]"
						aria-pressed={revealed}
						onClick={() => setRevealed((r) => !r)}
					>
						{revealed ? "Hide my Floor" : "Show my Floor"}
					</button>
				</div>
			</div>

			<div className="mt-3 grid grid-cols-2 gap-2 desk:grid-cols-[2fr_1fr_1fr_1fr] desk:gap-3">
				<label className="col-span-2 flex flex-col gap-1 text-[13px] text-mut desk:col-span-1">
					Market Bucket
					<select
						className="h-9 rounded-md border border-line bg-paper px-2 text-[15px] text-ink"
						value={bucketKey(bucket)}
						onChange={(e) => setSelected(e.target.value)}
					>
						{buckets.map((b) => (
							<option key={bucketKey(b)} value={bucketKey(b)}>
								{bucketTitle(b)}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1 text-[13px] text-mut">
					Compare
					<select
						className="h-9 rounded-md border border-line bg-paper px-2 text-[15px] text-ink"
						value={part}
						onChange={(e) =>
							setPart(e.target.value === "base" ? "base" : "total")
						}
					>
						<option value="total">Total</option>
						<option value="base">Base</option>
					</select>
				</label>
				<div className="col-span-2 grid grid-cols-2 gap-2 desk:col-span-2 desk:gap-3">
					<label
						className="flex flex-col gap-1 text-[13px] text-mut"
						htmlFor={`${ids}-min`}
					>
						Recruiter band from (£k)
						<Input
							id={`${ids}-min`}
							inputMode="decimal"
							className="bg-paper text-ink"
							value={minText}
							onChange={(e) => setMinText(e.target.value)}
						/>
					</label>
					<label
						className="flex flex-col gap-1 text-[13px] text-mut"
						htmlFor={`${ids}-max`}
					>
						to (£k)
						<Input
							id={`${ids}-max`}
							inputMode="decimal"
							className="bg-paper text-ink"
							value={maxText}
							onChange={(e) => setMaxText(e.target.value)}
						/>
					</label>
				</div>
			</div>

			<div
				className="relative mt-6 mb-2 h-[9px] rounded-lg bg-line"
				data-testid="compare-track"
			>
				{stats ? (
					<span
						className="absolute h-full rounded-lg bg-a/25"
						style={span(stats.min, stats.max)}
						title="Market Bucket range"
					/>
				) : null}
				{band ? (
					<span
						className="absolute h-full rounded-lg bg-a"
						style={span(band.min, band.max)}
						data-testid="band-span"
						title="Recruiter band"
					/>
				) : null}
				{stats ? (
					<i
						className="absolute -top-1.5 h-[21px] w-[3px] rounded-lg bg-ink"
						style={{ left: `${scale.pct(stats.median)}%` }}
						title="Median"
					/>
				) : null}
				{floorGbp !== null ? (
					<i
						className="absolute -top-1.5 h-[21px] w-[3px] rounded-lg bg-bad"
						style={{ left: `${scale.pct(floorGbp)}%` }}
						title="Your Floor, private"
						data-testid="floor-marker"
					/>
				) : null}
			</div>
			<div className="flex justify-between text-[13px] text-mut">
				<span>{formatMoney(scale.lo)}</span>
				<span>{formatMoney(scale.hi)}</span>
			</div>

			<div className="mt-2 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 font-head font-bold">
				<b className="text-a" data-testid="compare-band">
					{band
						? `Recruiter band · ${formatRange(band)}`
						: "Enter a recruiter's band"}
				</b>
				<b data-testid="compare-median">
					{stats
						? `Median ${part === "total" ? "total" : "base"} · ${formatMoney(stats.median)}`
						: `No ${part} figures in this bucket`}
				</b>
				{revealed ? (
					<FloorLine
						loading={floor.isPending}
						failed={floor.isError}
						floorGbp={floorGbp}
					/>
				) : null}
			</div>
		</Card>
	);
}

function FloorLine({
	loading,
	failed,
	floorGbp,
}: {
	loading: boolean;
	failed: boolean;
	floorGbp: number | null;
}) {
	if (loading) return <span className="text-mut">Loading your Floor...</span>;
	if (failed)
		return (
			<span role="alert" className="text-bad">
				Could not load your Floor.
			</span>
		);
	if (floorGbp === null)
		return (
			<span className="font-body font-normal text-mut">
				No Floor in your{" "}
				<Link
					to="/settings/profile"
					className="font-semibold text-a underline-offset-4 hover:underline"
				>
					Profile
				</Link>
			</span>
		);
	return (
		<b className="text-bad" data-testid="floor-value">
			Private Floor · {formatMoney(floorGbp)}
		</b>
	);
}
