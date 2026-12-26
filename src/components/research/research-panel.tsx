/**
 * Company Research on the Recruiter Thread screen (`research.on-demand`,
 * `research.cache-24h`): a button that asks for the report, the report
 * while it runs and once it is done, reused for 24 hours.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Button } from "#/components/ui/button";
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

export function ResearchPanel({ threadId }: { threadId: string }) {
	const queryClient = useQueryClient();
	const queryKey = researchKeys.thread(threadId);
	const research = useQuery({
		queryKey,
		queryFn: () => getResearch({ data: { threadId } }),
		// The worker publishes when the report is done; polling covers a tab
		// with realtime off.
		refetchInterval: (query) =>
			query.state.data?.report?.state === "running" ? POLL_MS : false,
	});
	const ask = useMutation({
		mutationFn: () => requestResearch({ data: { threadId } }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey }),
	});

	let body: ReactNode;
	if (research.isPending) body = <p className="text-sm text-mut">Loading...</p>;
	else if (research.isError)
		body = <p role="alert">Could not load Company Research.</p>;
	else if (research.data.company === null)
		body = (
			<p className="text-sm text-mut">
				This Recruiter Thread names no company, so there is nothing to research
				yet.
			</p>
		);
	else {
		const { company, report } = research.data;
		const running = report?.state === "running" || ask.isPending;
		const canAsk = !running && !(report?.state === "done" && isFresh(report));
		body = (
			<>
				{report?.state === "done" && report.markdown ? (
					<ReportBody markdown={report.markdown} createdAt={report.createdAt} />
				) : null}
				{report?.state === "failed" && !ask.isPending ? (
					<p role="alert" className="text-sm text-bad">
						Company Research failed: {report.error ?? "unknown error"}
					</p>
				) : null}
				{running ? (
					<output className="text-sm text-mut">
						Researching {company}. This takes a minute or two.
					</output>
				) : null}
				{ask.isError ? (
					<p role="alert" className="text-sm text-bad">
						{ask.error instanceof Error
							? ask.error.message
							: "Could not start Company Research."}
					</p>
				) : null}
				{canAsk ? (
					<div className="flex flex-wrap items-center gap-3">
						<Button onClick={() => ask.mutate()} data-testid="research-ask">
							{report ? "Research again" : `Research ${company}`}
						</Button>
						<small className="text-mut">
							One call on your LLM Key; the report is kept for 24 hours.
						</small>
					</div>
				) : null}
			</>
		);
	}

	return (
		<section
			className="mt-5 rounded-card border border-line bg-paper p-4 desk:p-5"
			aria-labelledby={`research-${threadId}`}
			data-testid="research-panel"
		>
			<h3 id={`research-${threadId}`} className="mb-3">
				Company Research
			</h3>
			<div className="flex flex-col gap-3">{body}</div>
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
			<small className="text-mut">
				Made {new Date(createdAt).toLocaleString("en-GB")}
			</small>
		</div>
	);
}

function BlockView({ block }: { block: Block }) {
	if (block.kind === "heading")
		return <h4 className="mt-1 font-head text-base font-bold">{block.text}</h4>;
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
