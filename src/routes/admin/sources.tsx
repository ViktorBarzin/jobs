import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { app } from "#/app.config";
import { SourceList } from "#/components/admin-sources/source-list";
import { sourceName } from "#/components/roles/format";
import { adminKeys } from "#/lib/query-keys";
import {
	adminJobSources,
	adminRunSource,
	type JobSourceView,
} from "#/server/roles/admin-sources.functions";

/**
 * Job Sources (`jobs.sources`, `outcome.jobs-parity`): each source's last
 * status and runs, and Run now. The admin check runs in each server
 * function; the /admin layout shows its error to anyone else.
 */
export const Route = createFileRoute("/admin/sources")({
	component: JobSources,
});

function JobSources() {
	const { shell } = Route.useRouteContext();
	const queryClient = useQueryClient();
	const sources = useQuery({
		queryKey: [...adminKeys.all, "job-sources"],
		queryFn: () => adminJobSources(),
		refetchInterval: shell.realtime ? 30_000 : app.pollMs,
	});
	const run = useMutation({
		mutationFn: (slug: JobSourceView["slug"]) =>
			adminRunSource({ data: { slug } }),
		onSettled: () =>
			void queryClient.invalidateQueries({ queryKey: adminKeys.all }),
	});

	return (
		<>
			<h2 className="mb-1 text-[22px]">Job Sources</h2>
			<p className="mb-4 text-[13px] text-mut">
				Each run asks once per request and stops at the first refusal.
			</p>
			{run.isSuccess && run.variables ? (
				<output className="block mb-3 text-a">
					{sourceName(run.variables)}: run queued.
				</output>
			) : null}
			{run.isError ? (
				<p role="alert" className="mb-3 text-bad">
					Could not queue the run.
				</p>
			) : null}
			{sources.isPending ? (
				<p className="text-mut">Loading Job Sources...</p>
			) : sources.isError ? (
				<p role="alert">
					{sources.error instanceof Error
						? sources.error.message
						: "Could not load the Job Sources."}
				</p>
			) : (
				<SourceList
					sources={sources.data}
					now={new Date()}
					running={run.isPending ? (run.variables ?? null) : null}
					onRun={(slug) => run.mutate(slug)}
				/>
			)}
		</>
	);
}
