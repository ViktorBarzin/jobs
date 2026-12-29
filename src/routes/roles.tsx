import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@viktorbarzin/ui";
import { useState } from "react";
import { app } from "#/app.config";
import { AddCompany } from "#/components/roles/add-company";
import { shortDate, sourceName } from "#/components/roles/format";
import {
	DEFAULT_FILTERS,
	filterInput,
	type RoleFilterState,
	RoleFilters,
} from "#/components/roles/role-filters";
import { RoleList } from "#/components/roles/role-list";
import { PageTitle } from "#/components/shell/page-title";
import { jobsKeys } from "#/lib/query-keys";
import {
	listJobs,
	listSourceNotices,
	type SourceNotice,
} from "#/server/roles/roles.functions";

/**
 * Roles: the shared catalogue (`jobs.shared-catalogue`) deduped
 * (`jobs.dedupe`) and ranked for the User's Profile
 * (`jobs.rank-by-profile`), with filters (a sheet on a phone), Add company
 * (`jobs.add-company`), and a line for each blocked Job Source.
 */
export const Route = createFileRoute("/roles")({
	component: Roles,
});

function Roles() {
	const { shell } = Route.useRouteContext();
	const [filters, setFilters] = useState<RoleFilterState>(DEFAULT_FILTERS);
	const [sheet, setSheet] = useState(false);
	const input = filterInput(filters);
	const refetchInterval = shell.realtime ? false : app.pollMs;
	const list = useInfiniteQuery({
		queryKey: [...jobsKeys.all, "list", input],
		queryFn: ({ pageParam }) =>
			listJobs({
				data: { ...input, ...(pageParam ? { cursor: pageParam } : {}) },
			}),
		initialPageParam: "",
		getNextPageParam: (page) => page.nextCursor ?? undefined,
		refetchInterval,
	});
	const notices = useQuery({
		queryKey: [...jobsKeys.all, "notices"],
		queryFn: () => listSourceNotices(),
		refetchInterval,
	});
	const roles = list.data?.pages.flatMap((p) => p.roles) ?? [];

	return (
		<>
			<PageTitle title="Roles">
				<small className="text-[13px] text-muted-foreground">
					Ranked for your Profile
				</small>
				<button
					type="button"
					onClick={() => setSheet(true)}
					className="ml-auto h-10 rounded-xl border border-border bg-card px-4 font-semibold md:hidden"
					data-testid="roles-filters-open"
				>
					Filters
				</button>
			</PageTitle>
			<RoleFilters
				value={filters}
				onChange={setFilters}
				open={sheet}
				onClose={() => setSheet(false)}
			/>
			{list.isPending ? (
				<p className="text-muted-foreground">Loading Roles...</p>
			) : list.isError ? (
				<p role="alert">Could not load the Roles.</p>
			) : roles.length === 0 ? (
				<Card className="gap-0 p-6" data-testid="roles-empty">
					<p className="text-muted-foreground">No Roles match these filters.</p>
				</Card>
			) : (
				<>
					<RoleList roles={roles} now={new Date()} />
					{list.hasNextPage ? (
						<button
							type="button"
							onClick={() => void list.fetchNextPage()}
							disabled={list.isFetchingNextPage}
							className="mt-4 h-11 w-full rounded-xl border border-border bg-card font-semibold hover:text-primary md:w-auto md:px-6"
						>
							{list.isFetchingNextPage ? "Loading..." : "More Roles"}
						</button>
					) : null}
				</>
			)}
			<Notices notices={notices.data ?? []} />
			<AddCompany />
		</>
	);
}

function Notices({ notices }: { notices: SourceNotice[] }) {
	if (notices.length === 0) return null;
	return (
		<ul
			className="my-4 text-[14px] text-muted-foreground"
			data-testid="source-notices"
		>
			{notices.map((n) => (
				<li key={n.slug}>
					Job Source · {sourceName(n.slug)}: {n.status}
					{n.since ? ` since ${shortDate(new Date(n.since))}` : ""}
				</li>
			))}
		</ul>
	);
}
