import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@viktorbarzin/ui";
import { app } from "#/app.config";
import { BandCompare } from "#/components/market/band-compare";
import { BucketList, HiddenNotice } from "#/components/market/bucket-list";
import { PageTitle } from "#/components/shell/page-title";
import { marketKeys } from "#/lib/query-keys";
import { getMarket } from "#/server/comp/market.functions";

/**
 * A link that opens the compare on one bucket with a recruiter's band, e.g.
 * `/market?company=Hudson%20River&level=staff&location=london&min=260000&max=320000`.
 */
export interface MarketSearch {
	company?: string;
	level?: string;
	location?: string;
	/** GBP, yearly. */
	min?: number;
	max?: number;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length <= 200 ? value : undefined;
}

function amount(value: unknown): number | undefined {
	const n = typeof value === "string" ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e8
		? n
		: undefined;
}

/**
 * Market: Market Buckets in GBP (`market.pooled-buckets`), the hidden ones
 * with their reason (`market.k-threshold`), the recruiter band compare, and
 * the Floor hidden until "Show my Floor" (`profile.floor-private`).
 */
export const Route = createFileRoute("/market")({
	validateSearch: (search: Record<string, unknown>): MarketSearch => {
		const out: MarketSearch = {};
		const company = text(search.company);
		const level = text(search.level);
		const location = text(search.location);
		const min = amount(search.min);
		const max = amount(search.max);
		if (company !== undefined) out.company = company;
		if (level !== undefined) out.level = level;
		if (location !== undefined) out.location = location;
		if (min !== undefined) out.min = min;
		if (max !== undefined) out.max = max;
		return out;
	},
	component: Market,
});

function Title() {
	return (
		<PageTitle title="Market">
			<small className="text-[13px] text-muted-foreground">
				Annual pay · GBP · Median and range
			</small>
		</PageTitle>
	);
}

function Market() {
	const { shell } = Route.useRouteContext();
	const search = Route.useSearch();
	const market = useQuery({
		queryKey: marketKeys.all,
		queryFn: () => getMarket({ data: {} }),
		// New Comp Points arrive over SSE; with realtime off, poll instead.
		refetchInterval: shell.realtime ? false : app.pollMs,
	});

	if (market.isPending)
		return (
			<>
				<Title />
				<p className="text-muted-foreground">Loading...</p>
			</>
		);
	if (market.isError)
		return (
			<>
				<Title />
				<p role="alert">Could not load the Market.</p>
			</>
		);
	const { buckets, hidden, hiddenSingleUser } = market.data;
	const start = {
		bucketKey:
			search.company !== undefined
				? `${search.company}|${search.level ?? ""}|${search.location ?? ""}`
				: null,
		min: search.min ?? null,
		max: search.max ?? null,
	};
	return (
		<div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1">
			<Title />
			{buckets.length === 0 ? (
				<Card className="gap-0 p-6" data-testid="market-empty">
					<p className="text-muted-foreground">
						No Market Bucket has 3 Comp Points yet.
					</p>
				</Card>
			) : (
				<>
					<BandCompare buckets={buckets} start={start} />
					<BucketList buckets={buckets} />
				</>
			)}
			<HiddenNotice hidden={hidden} hiddenSingleUser={hiddenSingleUser} />
		</div>
	);
}
