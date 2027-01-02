/**
 * Compare one recruiter's band against a Market Bucket, as in the Tide mock:
 * a track with the bucket's range, its median and the band. The Floor stays
 * off the page until "Show my Floor": before that nothing about it is
 * fetched or drawn, no marker and no "under your Floor" (`profile.floor-private`).
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	Card,
	Input,
	NativeSelect,
	NativeSelectOption,
} from "@viktorbarzin/ui";
import { useId, useState } from "react";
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
		<Card
			className="gap-0 mb-5 p-4 md:px-6 md:py-5"
			data-testid="market-compare"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 md:gap-3.5">
				<h2
					className="font-heading font-semibold text-[18px] md:text-[21px]"
					data-testid="compare-title"
				>
					{bucketTitle(bucket)}
				</h2>
				<div className="flex items-center gap-3">
					<small className="text-[13px] text-muted-foreground">
						Floor · private
					</small>
					<button
						type="button"
						className="rounded-xl border border-border bg-card px-4 py-2.5 font-semibold hover:text-primary hover:shadow-[inset_0_0_0_1px_var(--primary)]"
						aria-pressed={revealed}
						onClick={() => setRevealed((r) => !r)}
					>
						{revealed ? "Hide my Floor" : "Show my Floor"}
					</button>
				</div>
			</div>

			<div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-[2fr_1fr_1fr_1fr] lg:gap-3">
				<label
					className="col-span-2 flex flex-col gap-1 text-[13px] text-muted-foreground lg:col-span-1"
					htmlFor={`${ids}-bucket`}
				>
					Market Bucket
					<NativeSelect
						id={`${ids}-bucket`}
						className="w-full text-foreground"
						value={bucketKey(bucket)}
						onChange={(e) => setSelected(e.target.value)}
					>
						{buckets.map((b) => (
							<NativeSelectOption key={bucketKey(b)} value={bucketKey(b)}>
								{bucketTitle(b)}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</label>
				<label
					className="flex flex-col gap-1 text-[13px] text-muted-foreground"
					htmlFor={`${ids}-part`}
				>
					Compare
					<NativeSelect
						id={`${ids}-part`}
						className="w-full text-foreground"
						value={part}
						onChange={(e) =>
							setPart(e.target.value === "base" ? "base" : "total")
						}
					>
						<NativeSelectOption value="total">Total</NativeSelectOption>
						<NativeSelectOption value="base">Base</NativeSelectOption>
					</NativeSelect>
				</label>
				<div className="col-span-2 grid grid-cols-2 gap-2 lg:col-span-2 lg:gap-3">
					<label
						className="flex flex-col gap-1 text-[13px] text-muted-foreground"
						htmlFor={`${ids}-min`}
					>
						Recruiter band from (£k)
						<Input
							id={`${ids}-min`}
							inputMode="decimal"
							className="bg-card text-foreground"
							value={minText}
							onChange={(e) => setMinText(e.target.value)}
						/>
					</label>
					<label
						className="flex flex-col gap-1 text-[13px] text-muted-foreground"
						htmlFor={`${ids}-max`}
					>
						to (£k)
						<Input
							id={`${ids}-max`}
							inputMode="decimal"
							className="bg-card text-foreground"
							value={maxText}
							onChange={(e) => setMaxText(e.target.value)}
						/>
					</label>
				</div>
			</div>

			<div
				className="relative mt-6 mb-2 h-[9px] rounded-lg bg-border"
				data-testid="compare-track"
			>
				{stats ? (
					<span
						className="absolute h-full rounded-lg bg-primary/25"
						style={span(stats.min, stats.max)}
						title="Market Bucket range"
					/>
				) : null}
				{band ? (
					<span
						className="absolute h-full rounded-lg bg-primary"
						style={span(band.min, band.max)}
						data-testid="band-span"
						title="Recruiter band"
					/>
				) : null}
				{stats ? (
					<i
						className="absolute -top-1.5 h-[21px] w-[3px] rounded-lg bg-foreground"
						style={{ left: `${scale.pct(stats.median)}%` }}
						title="Median"
					/>
				) : null}
				{floorGbp !== null ? (
					<i
						className="absolute -top-1.5 h-[21px] w-[3px] rounded-lg bg-destructive"
						style={{ left: `${scale.pct(floorGbp)}%` }}
						title="Your Floor, private"
						data-testid="floor-marker"
					/>
				) : null}
			</div>
			<div className="flex justify-between text-[13px] text-muted-foreground">
				<span>{formatMoney(scale.lo)}</span>
				<span>{formatMoney(scale.hi)}</span>
			</div>

			<div className="mt-2 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1.5 font-heading font-bold">
				<b className="text-primary" data-testid="compare-band">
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
	if (loading)
		return <span className="text-muted-foreground">Loading your Floor...</span>;
	if (failed)
		return (
			<span role="alert" className="text-destructive">
				Could not load your Floor.
			</span>
		);
	if (floorGbp === null)
		return (
			<span className=" font-normal text-muted-foreground">
				No Floor in your{" "}
				<Link
					to="/settings/profile"
					className="font-semibold text-primary underline underline-offset-4"
				>
					Profile
				</Link>
			</span>
		);
	return (
		<b className="text-destructive" data-testid="floor-value">
			Private Floor · {formatMoney(floorGbp)}
		</b>
	);
}
