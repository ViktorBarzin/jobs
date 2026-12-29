/**
 * Company Research on the Recruiter Thread screen (`research.on-demand`,
 * `research.cache-24h`, `inbox.thread-actions`). `useCompanyResearch` is
 * the one owner of the research query and the ask; the thread's action row
 * shows `ResearchAsk`, and `ResearchPanel` under the row shows the report
 * while it runs and once it is done, reused for 24 hours.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ROW_BUTTON } from "#/components/inbox/thread-actions";
import { researchKeys } from "#/lib/query-keys";
import {
	getResearch,
	type ResearchView,
	requestResearch,
} from "#/server/research/research.functions";
import { type Block, type Inline, parseMarkdown } from "./markdown";

const DAY_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 3_000;

type Report = NonNullable<ResearchView["report"]>;

function isFresh(report: Report): boolean {
	return Date.now() - new Date(report.createdAt).getTime() < DAY_MS;
}

export type CompanyResearch = ReturnType<typeof useCompanyResearch>;

export function useCompanyResearch(threadId: string) {
	const queryClient = useQueryClient();
	const queryKey = researchKeys.thread(threadId);
	const query = useQuery({
		queryKey,
		queryFn: () => getResearch({ data: { threadId } }),
		// The worker publishes when the report is done; polling covers a tab
		// with realtime off.
		refetchInterval: (q) =>
			q.state.data?.report?.state === "running" ? POLL_MS : false,
	});
	const ask = useMutation({
		mutationFn: () => requestResearch({ data: { threadId } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey }),
	});
	return { threadId, query, ask };
}

/** "Research <company>" or "Research again"; null while it runs or while a fresh report exists. */
export function ResearchAsk({ research }: { research: CompanyResearch }) {
	const { query, ask } = research;
	if (!query.data || query.data.company === null) return null;
	const { company, report } = query.data;
	const running = report?.state === "running" || ask.isPending;
	if (running || (report?.state === "done" && isFresh(report))) return null;
	return (
		<button
			type="button"
			className={ROW_BUTTON}
			onClick={() => ask.mutate()}
			data-testid="research-ask"
		>
			{report ? "Research again" : `Research ${company}`}
		</button>
	);
}

/** The report, its progress or its error; nothing until there is one. */
export function ResearchPanel({ research }: { research: CompanyResearch }) {
	const { query, ask, threadId } = research;
	if (query.isPending) return null;
	const askError = ask.isError ? (
		<p role="alert" className="text-sm text-destructive">
			{ask.error instanceof Error
				? ask.error.message
				: "Could not start Company Research."}
		</p>
	) : null;
	if (query.isError)
		return (
			<p role="alert" className="mt-5 text-sm text-destructive">
				Could not load Company Research.
			</p>
		);
	const { company, report } = query.data;
	const running = report?.state === "running" || ask.isPending;
	const done = report?.state === "done" && report.markdown ? report : null;
	const failed = report?.state === "failed" && !ask.isPending ? report : null;
	if (!done && !failed && !running && !askError) return null;
	return (
		<section
			className="mt-5 rounded-xl border border-border bg-card p-4 md:p-5"
			aria-labelledby={`research-${threadId}`}
			data-testid="research-panel"
		>
			<h3
				id={`research-${threadId}`}
				className="font-heading text-base font-semibold mb-3"
			>
				Company Research
			</h3>
			<div className="flex flex-col gap-3">
				{done?.markdown ? (
					<ReportBody markdown={done.markdown} createdAt={done.createdAt} />
				) : null}
				{failed ? (
					<p role="alert" className="text-sm text-destructive">
						Company Research failed: {failed.error ?? "unknown error"}
					</p>
				) : null}
				{running ? (
					<output className="text-sm text-muted-foreground">
						Researching {company}...
					</output>
				) : null}
				{askError}
			</div>
		</section>
	);
}

function ReportBody({
	markdown,
	createdAt,
}: {
	markdown: string;
	createdAt: string;
}) {
	return (
		<div data-testid="research-report" className="flex flex-col gap-2.5">
			{parseMarkdown(markdown).map((block) => (
				<BlockView key={block.key} block={block} />
			))}
			<small className="text-muted-foreground">
				Made {new Date(createdAt).toLocaleString("en-GB")}
			</small>
		</div>
	);
}

function BlockView({ block }: { block: Block }) {
	if (block.kind === "heading")
		return (
			<h4 className="font-semibold mt-1 font-heading text-base font-bold">
				{block.text}
			</h4>
		);
	if (block.kind === "list")
		return (
			<ul className="list-disc space-y-1 pl-5 text-sm">
				{block.items.map((item) => (
					<li key={item.key}>
						<InlineView inlines={item.inlines} />
					</li>
				))}
			</ul>
		);
	return (
		<p className="max-w-prose text-sm">
			<InlineView inlines={block.inlines} />
		</p>
	);
}

function InlineView({ inlines }: { inlines: Inline[] }) {
	return (
		<>
			{inlines.map((part) => {
				if (part.kind === "bold")
					return <strong key={part.key}>{part.text}</strong>;
				if (part.kind === "italic") return <em key={part.key}>{part.text}</em>;
				return <span key={part.key}>{part.text}</span>;
			})}
		</>
	);
}
