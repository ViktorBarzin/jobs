/**
 * The Inbox screen (Tide): "N Drafts waiting" by the title, the queue of
 * Recruiter Threads on the left and the open thread on the right on a desk;
 * on a phone the list, then the thread on its own page. After Send or
 * Ignore a toast offers Undo and Next Draft. Every thread with a Draft
 * waiting loads in full, so the list and Next Draft reach each one the
 * "N Drafts waiting" chip counts; older threads load a page at a time. A User with no LLM Key sees
 * why no mail is read (`llm.no-key-no-mail`); a key that stopped working
 * shows its error (`llm.stop-on-auth-error`). "Sends at" reads the User's
 * time zone from the Brief query (spec 002), Europe/London until it loads.
 *
 * The test ids `inbox-threads`, `inbox-empty` and `inbox-blocked` are used
 * by the plumbing e2e tests.
 */
import {
	useInfiniteQuery,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Card } from "@viktorbarzin/ui";
import { type ReactNode, useEffect, useState } from "react";
import { PageTitle } from "#/components/shell/page-title";
import { briefKeys, inboxKeys } from "#/lib/query-keys";
import {
	getThread,
	type InboxLlmError,
	type InboxPage,
	type InboxThread,
	listInbox,
	undoDraft,
} from "#/server/inbox/inbox.functions";
import { getBrief } from "#/server/profile/brief.functions";
import type { DraftAction } from "./draft-card";
import { inboxOrder, isWaiting } from "./format";
import { ThreadList } from "./thread-list";
import { ThreadView } from "./thread-view";

const TOAST_MS = 10_000;
/** The Profile's default time zone (`autoprobe.time-zone`). */
const DEFAULT_TIME_ZONE = "Europe/London";

/** The User's time zone, shared with the Brief page's query. */
function useTimeZone(): string {
	const brief = useQuery({
		queryKey: briefKeys.all,
		queryFn: () => getBrief(),
	});
	return brief.data?.timeZone ?? DEFAULT_TIME_ZONE;
}

function listQuery(view: "waiting" | "all", pollMs: number | false) {
	return {
		queryKey: [...inboxKeys.all, "list", view],
		queryFn: ({ pageParam }: { pageParam: string }) =>
			listInbox({
				data: { view, ...(pageParam ? { cursor: pageParam } : {}) },
			}),
		initialPageParam: "",
		getNextPageParam: (page: InboxPage) =>
			"blocked" in page ? undefined : (page.nextCursor ?? undefined),
		refetchInterval: pollMs,
	};
}

function threadsOf(pages: InboxPage[] | undefined): InboxThread[] {
	return (pages ?? []).flatMap((page) =>
		"blocked" in page ? [] : page.threads,
	);
}

export function InboxScreen({
	threadId,
	pollMs,
}: {
	/** The thread in the URL; null on `/`, where a desk shows the first waiting one. */
	threadId: string | null;
	/** Refetch interval when realtime is off; false when it is on. */
	pollMs: number | false;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [toast, setToast] = useState<
		(DraftAction & { threadId: string }) | null
	>(null);
	const waiting = useInfiniteQuery(listQuery("waiting", pollMs));
	const all = useInfiniteQuery(listQuery("all", pollMs));
	const timeZone = useTimeZone();
	const { hasNextPage, isFetchingNextPage, fetchNextPage } = waiting;

	useEffect(() => {
		if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
	}, [hasNextPage, isFetchingNextPage, fetchNextPage]);

	useEffect(() => {
		if (!toast) return;
		const timer = setTimeout(() => setToast(null), TOAST_MS);
		return () => clearTimeout(timer);
	}, [toast]);

	if (waiting.isPending || all.isPending)
		return (
			<>
				<PageTitle title="Inbox" />
				<p className="text-muted-foreground">Loading...</p>
			</>
		);
	if (waiting.isError || all.isError)
		return (
			<>
				<PageTitle title="Inbox" />
				<p role="alert">Could not load the Inbox.</p>
			</>
		);
	const data = waiting.data.pages[0];
	if (!data || "blocked" in data)
		return (
			<>
				<PageTitle title="Inbox" />
				<Card className="gap-0 p-6" data-testid="inbox-blocked">
					<p>
						Jobs reads mail only with an LLM Key.{" "}
						<Link
							className="font-semibold text-primary underline-offset-4 hover:underline"
							to="/settings/llm"
						>
							Add an LLM Key
						</Link>
						.
					</p>
				</Card>
			</>
		);

	const byId = new Map<string, InboxThread>();
	for (const t of [
		...threadsOf(all.data.pages),
		...threadsOf(waiting.data.pages),
	])
		byId.set(t.id, t);
	const threads = inboxOrder([...byId.values()]);
	const firstWaiting = threads.find((t) => isWaiting(t.draft)) ?? threads[0];
	const selectedId = threadId ?? firstWaiting?.id ?? null;

	// A newer Draft on the thread (Draft reply or Decline after Ignore) ends the
	// Undo: the server answers too_late for an older one.
	function superseded(action: DraftAction & { threadId: string }): boolean {
		const latest = byId.get(action.threadId)?.draft;
		return (
			latest !== null && latest !== undefined && latest.id !== action.draftId
		);
	}

	function nextDraft(after: string) {
		setToast(null);
		const next = threads.find((t) => t.id !== after && isWaiting(t.draft));
		void navigate(
			next
				? { to: "/inbox/$threadId", params: { threadId: next.id } }
				: { to: "/" },
		);
	}

	async function undo(action: DraftAction & { threadId: string }) {
		setToast(null);
		await undoDraft({ data: { draftId: action.draftId } });
		await queryClient.invalidateQueries({ queryKey: inboxKeys.all });
		void navigate({
			to: "/inbox/$threadId",
			params: { threadId: action.threadId },
		});
	}

	return (
		<>
			<PageTitle title="Inbox">
				<b
					className="rounded-full bg-secondary px-3 py-1 font-heading text-sm text-primary"
					data-testid="drafts-waiting"
				>
					{data.waitingCount} Draft{data.waitingCount === 1 ? "" : "s"} waiting
				</b>
			</PageTitle>
			{data.llmError ? <LlmErrorBanner error={data.llmError} /> : null}
			{threads.length === 0 && !threadId ? (
				<Card className="gap-0 p-6" data-testid="inbox-empty">
					<p className="text-muted-foreground">No Recruiter Threads yet.</p>
				</Card>
			) : (
				<div className="grid gap-6 lg:grid-cols-[34%_1fr]">
					<Card
						className={`gap-0 self-start overflow-hidden py-0 ${threadId ? "hidden lg:block" : ""}`}
					>
						{threads.length === 0 ? (
							<p
								className="p-5 text-muted-foreground"
								data-testid="inbox-empty"
							>
								No Recruiter Threads yet.
							</p>
						) : (
							<ThreadList
								threads={threads}
								selectedId={selectedId}
								timeZone={timeZone}
							/>
						)}
						{all.hasNextPage ? (
							<button
								type="button"
								onClick={() => void all.fetchNextPage()}
								disabled={all.isFetchingNextPage}
								data-testid="inbox-more"
								className="h-11 w-full border-border border-t font-semibold hover:text-primary"
							>
								{all.isFetchingNextPage ? "Loading..." : "Older threads"}
							</button>
						) : null}
					</Card>
					<div className={threadId ? "" : "hidden lg:block"}>
						{selectedId ? (
							<OpenThread
								id={selectedId}
								pollMs={pollMs}
								timeZone={timeZone}
								llmError={data.llmError}
								onDone={(action) => {
									setToast({ ...action, threadId: selectedId });
									void queryClient.invalidateQueries({
										queryKey: inboxKeys.all,
									});
								}}
							/>
						) : null}
					</div>
				</div>
			)}
			{toast && !superseded(toast) ? (
				<Toast
					label={toast.kind === "sent" ? "Sent" : "Ignored"}
					onUndo={() => void undo(toast)}
					onNext={() => nextDraft(toast.threadId)}
				/>
			) : null}
		</>
	);
}

function OpenThread({
	id,
	pollMs,
	timeZone,
	llmError,
	onDone,
}: {
	id: string;
	pollMs: number | false;
	timeZone: string;
	llmError: InboxLlmError | null;
	onDone: (action: DraftAction) => void;
}) {
	const thread = useQuery({
		queryKey: inboxKeys.thread(id),
		queryFn: () => getThread({ data: { id } }),
		refetchInterval: pollMs,
		retry: false,
	});
	if (thread.isPending)
		return <p className="text-muted-foreground">Loading...</p>;
	if (thread.isError)
		return (
			<Card className="gap-0 p-6" data-testid="thread-missing">
				<p>
					No such Recruiter Thread.{" "}
					<Link to="/" className="font-semibold text-primary">
						Back to the Inbox
					</Link>
				</p>
			</Card>
		);
	return (
		<ThreadView
			key={id}
			thread={thread.data}
			timeZone={timeZone}
			llmError={llmError}
			onDone={onDone}
		/>
	);
}

function LlmErrorBanner({ error }: { error: InboxLlmError }) {
	const what: Record<string, string> = {
		auth: "Your LLM Key was refused",
		payment: "Your LLM provider reports no credit left",
		rate_limit: "Your LLM provider is rate limiting the key",
	};
	return (
		<div
			role="alert"
			data-testid="inbox-llm-error"
			className="mb-4 rounded-xl border border-destructive/30 bg-card p-4 text-sm md:mb-6"
		>
			<p className="font-semibold text-destructive">
				{what[error.errorClass] ?? "Your LLM Key gave an error"}. Mail reading
				is paused until the next run.
			</p>
			<p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">
				{error.message}
			</p>
			<Link
				to="/settings/llm"
				className="mt-1 inline-block font-semibold text-primary underline-offset-4 hover:underline"
			>
				Check the LLM Key
			</Link>
		</div>
	);
}

function Toast({
	label,
	onUndo,
	onNext,
}: {
	label: ReactNode;
	onUndo: () => void;
	onNext: () => void;
}) {
	return (
		<output
			data-testid="draft-toast"
			className="fixed bottom-[calc(var(--ui-tabbar-height)+104px)] left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-xl bg-foreground py-2 pr-2 pl-4 text-sm text-card md:bottom-5 md:text-[15px]"
		>
			<span className="mr-1 font-semibold">{label}</span>
			<button
				type="button"
				className="min-h-11 rounded-lg bg-card px-3 font-semibold text-foreground"
				onClick={onUndo}
			>
				Undo
			</button>
			<button
				type="button"
				className="min-h-11 rounded-lg bg-card px-3 font-semibold text-foreground"
				onClick={onNext}
			>
				Next Draft
			</button>
		</output>
	);
}
