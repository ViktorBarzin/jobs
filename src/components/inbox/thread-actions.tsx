/**
 * The Recruiter Thread's action row (`inbox.thread-actions`), under the
 * company name and Fit: Draft reply and Decline while the thread has no
 * open Draft (`draft.on-request`), then the Company Research button the
 * parent passes in. The row wraps on a phone.
 *
 * After a request the worker writes the Draft: the row says "Writing a
 * Draft..." and refetches the thread every POLL_MS until a Draft is open
 * (realtime usually gets there first). A job that stops on the User's LLM
 * Key writes nothing but stores the error (`llm.stop-on-auth-error`): an
 * Inbox LLM error newer than the one at the click ends the wait with it.
 * The house model's errors are not stored, so the row gives up after
 * WAIT_MS. A Draft opening or closing clears what the row said, except
 * "A Draft is already open." while that Draft shows.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";

import { inboxKeys } from "#/lib/query-keys";
import {
	type InboxLlmError,
	type RequestDraftResult,
	requestDraft,
	type ThreadDetail,
} from "#/server/inbox/inbox.functions";

const POLL_MS = 2_000;
const WAIT_MS = 90_000;

/** A Draft kind to ask for, with the Inbox LLM error's time at the click. */
interface Ask {
	kind: "reply" | "decline";
	errorAt: string | null;
}

type Note =
	| { kind: "writing"; errorAt: string | null }
	| { kind: "open" }
	| { kind: "late" }
	| { kind: "error"; message: string };

/** The action row's buttons, Company Research's included. */
export const ROW_BUTTON =
	"min-h-11 rounded-xl border border-border bg-card px-4 font-semibold hover:text-primary hover:shadow-[inset_0_0_0_1px_var(--primary)]";

export function ThreadActions({
	thread,
	llmError,
	research,
}: {
	thread: Pick<ThreadDetail, "id" | "draft">;
	/** The Inbox's last error from the User's LLM Key; null when none. */
	llmError: InboxLlmError | null;
	/** The Company Research button; null while it is not offered. */
	research: ReactNode;
}) {
	const queryClient = useQueryClient();
	const openId = thread.draft?.id ?? null;
	const [note, setNote] = useState<Note | null>(null);
	const [seenOpenId, setSeenOpenId] = useState(openId);
	if (openId !== seenOpenId) {
		setSeenOpenId(openId);
		if (openId === null || note?.kind !== "open") setNote(null);
	}
	if (
		note?.kind === "writing" &&
		openId === null &&
		llmError?.at &&
		llmError.at !== note.errorAt
	)
		setNote({
			kind: "error",
			message: `No Draft: ${llmError.message || llmError.errorClass}`,
		});
	const writing = note?.kind === "writing" && openId === null;

	const ask = useMutation({
		mutationFn: ({ kind }: Ask): Promise<RequestDraftResult> =>
			requestDraft({ data: { threadId: thread.id, kind } }),
		onMutate: () => setNote(null),
		onSuccess: async (result, { errorAt }) => {
			setNote(result.ok ? { kind: "writing", errorAt } : { kind: "open" });
			await queryClient.invalidateQueries({ queryKey: inboxKeys.all });
		},
		onError: (error) =>
			setNote({
				kind: "error",
				message:
					error instanceof Error ? error.message : "Could not ask for a Draft.",
			}),
	});

	useEffect(() => {
		if (!writing) return;
		const poll = setInterval(() => {
			void queryClient.invalidateQueries({
				queryKey: inboxKeys.thread(thread.id),
			});
		}, POLL_MS);
		const late = setTimeout(() => setNote({ kind: "late" }), WAIT_MS);
		return () => {
			clearInterval(poll);
			clearTimeout(late);
		};
	}, [writing, thread.id, queryClient]);

	const canDraft = openId === null && !writing && !ask.isPending;
	return (
		<div data-testid="thread-actions">
			<div className="mt-3 flex flex-wrap gap-2 empty:hidden md:mt-4 md:gap-3">
				{canDraft ? (
					<>
						<button
							type="button"
							className={ROW_BUTTON}
							onClick={() =>
								ask.mutate({ kind: "reply", errorAt: llmError?.at ?? null })
							}
							data-testid="draft-reply"
						>
							Draft reply
						</button>
						<button
							type="button"
							className={ROW_BUTTON}
							onClick={() =>
								ask.mutate({ kind: "decline", errorAt: llmError?.at ?? null })
							}
							data-testid="draft-decline"
						>
							Decline
						</button>
					</>
				) : null}
				{research}
			</div>
			<NoteLine note={note} writing={writing || ask.isPending} />
		</div>
	);
}

function NoteLine({ note, writing }: { note: Note | null; writing: boolean }) {
	if (writing)
		return (
			<output className="mt-2 block text-sm text-muted-foreground">
				Writing a Draft...
			</output>
		);
	if (note?.kind === "open")
		return (
			<p className="mt-2 text-sm text-muted-foreground">
				A Draft is already open.
			</p>
		);
	if (note?.kind === "late")
		return (
			<p role="alert" className="mt-2 text-sm text-destructive">
				No Draft came back. Try again.
			</p>
		);
	if (note?.kind === "error")
		return (
			<p
				role="alert"
				className="mt-2 text-sm text-destructive [overflow-wrap:anywhere]"
			>
				{note.message}
			</p>
		);
	return null;
}
