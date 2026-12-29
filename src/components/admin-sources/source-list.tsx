/**
 * The Admin's Job Sources (`jobs.sources`, `outcome.jobs-parity`): each Job
 * Source with its last status, count and error, Run now, and its last 8
 * runs as the evidence for parity.
 */
import { ageText, shortDate, sourceName } from "#/components/roles/format";
import type { JobSourceView } from "#/server/roles/admin-sources.functions";

const STATUS_STYLE: Readonly<Record<string, string>> = {
	ok: "bg-secondary text-primary",
	partial: "bg-muted text-foreground",
	blocked: "bg-destructive/10 text-destructive",
	failed: "bg-destructive/10 text-destructive",
	skipped: "bg-muted text-muted-foreground",
	running: "bg-muted text-primary",
};

function Status({ status }: { status: string | null }) {
	return (
		<span
			className={`inline-block rounded-full px-2.5 py-0.5 font-heading text-[12px] font-bold ${status ? (STATUS_STYLE[status] ?? "bg-muted text-foreground") : "bg-muted text-muted-foreground"}`}
		>
			{status ?? "never run"}
		</span>
	);
}

export function SourceList({
	sources,
	now,
	running,
	onRun,
}: {
	sources: JobSourceView[];
	now: Date;
	/** The slug whose Run now is in flight. */
	running: string | null;
	onRun: (slug: JobSourceView["slug"]) => void;
}) {
	return (
		<ul className="grid gap-3" data-testid="job-sources">
			{sources.map((source) => (
				<li
					key={source.slug}
					data-testid={`job-source-${source.slug}`}
					className="rounded-xl bg-card p-4 ring-1 ring-foreground/10 md:px-5"
				>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
						<b className="font-heading text-[17px]">
							{sourceName(source.slug)}
						</b>
						<Status status={source.lastStatus} />
						{source.enabled ? null : (
							<span className="text-[13px] text-muted-foreground">
								turned off
							</span>
						)}
						<span className="text-[13px] text-muted-foreground">
							{source.produces === "roles" ? "Roles" : "Comp Points"}
							{source.cron ? ` · ${source.cron} UTC` : " · not scheduled"}
						</span>
						{source.queue ? (
							<button
								type="button"
								onClick={() => onRun(source.slug)}
								disabled={running !== null}
								className="ml-auto h-9 rounded-xl border border-border bg-card px-3.5 text-[14px] font-semibold hover:text-primary disabled:opacity-45"
							>
								{running === source.slug ? "Queued" : "Run now"}
							</button>
						) : null}
					</div>
					<p className="mt-1.5 text-[14px]">
						{source.lastRunAt ? (
							<span suppressHydrationWarning>
								Last run {ageText(new Date(source.lastRunAt), now)} ago ·{" "}
								{source.lastCount ?? 0}{" "}
								{source.produces === "roles" ? "Roles" : "Comp Points"}
							</span>
						) : (
							<span className="text-muted-foreground">No run yet</span>
						)}
					</p>
					{source.lastError ? (
						<p className="mt-1 text-[13px] break-words text-destructive">
							{source.lastError}
						</p>
					) : null}
					{source.runs.length > 0 ? (
						<details className="mt-2">
							<summary className="cursor-pointer text-[13px] font-semibold text-primary">
								{source.runs.length === 1
									? "Last run"
									: `Last ${source.runs.length} runs`}
							</summary>
							<table className="mt-2 w-full text-left text-[13px]">
								<thead className="text-muted-foreground">
									<tr>
										<th className="py-1 pr-3 font-normal">Started</th>
										<th className="py-1 pr-3 font-normal">Status</th>
										<th className="py-1 pr-3 font-normal">Requests</th>
										<th className="py-1 font-normal">Written</th>
									</tr>
								</thead>
								<tbody>
									{source.runs.map((run) => (
										<tr
											key={new Date(run.startedAt).toISOString()}
											className="border-border border-t"
										>
											<td className="py-1 pr-3" suppressHydrationWarning>
												{shortDate(new Date(run.startedAt))}{" "}
												{new Date(run.startedAt).toLocaleTimeString("en-GB", {
													hour: "2-digit",
													minute: "2-digit",
													timeZone: "Europe/London",
												})}
											</td>
											<td className="py-1 pr-3">
												<Status status={run.status} />
											</td>
											<td className="py-1 pr-3">{run.requests}</td>
											<td className="py-1">
												{run.rolesUpserted + run.pointsUpserted}
												{run.error ? (
													<span className="block text-destructive">
														{run.error}
													</span>
												) : null}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</details>
					) : null}
				</li>
			))}
		</ul>
	);
}
