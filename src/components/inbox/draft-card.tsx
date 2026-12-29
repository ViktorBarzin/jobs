/**
 * The Draft as the Tide mock shows it: the text on a pale wash, a 3-item
 * checklist under it that re-checks while the User edits, and a solid
 * Send / Edit / Ignore bar. On a phone the bar sits fixed above the tab bar
 * with the one-line Comp summary over it, in reach of a thumb. Send waits
 * until all three checks hold; the server runs the numbers guard again on
 * Approval (`draft.no-user-numbers`), so the checklist is a convenience,
 * not the gate. The parent keys it on the Draft's id, state and text, so a
 * changed Draft starts over and a refetch never drops an edit in progress.
 *
 * A scheduled Auto Probe shows "Sends at HH:MM" in the User's time zone
 * with Cancel, which turns it into a Draft waiting for Approval
 * (`autoprobe.cancel`); Send, Edit and Ignore work as for any Draft, and
 * Edit cancels the Auto Probe first.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { inboxKeys } from "#/lib/query-keys";
import {
	type ApproveResult,
	approveDraft,
	cancelAutoProbe,
	checkDraft,
	type DraftCheck,
	ignoreDraft,
	type OpenDraftView,
} from "#/server/inbox/inbox.functions";
import { draftKindName, sendsAtLabel } from "./format";

const RECHECK_MS = 250;

export type DraftAction =
	| { kind: "sent"; draftId: string; undoUntil: string }
	| { kind: "ignored"; draftId: string };

export function DraftCard({
	draft,
	comp,
	timeZone,
	onDone,
}: {
	draft: OpenDraftView;
	/** The one-line Comp summary shown over the bar on a phone. */
	comp: string;
	/** The User's, for "Sends at". */
	timeZone: string;
	onDone: (action: DraftAction) => void;
}) {
	const ids = useId();
	const queryClient = useQueryClient();
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState(draft.body);
	const [checks, setChecks] = useState<DraftCheck[]>(draft.checks);
	const [checking, setChecking] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const area = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		if (text === draft.body) {
			setChecks(draft.checks);
			setChecking(false);
			return;
		}
		setChecking(true);
		let live = true;
		const timer = setTimeout(() => {
			checkDraft({ data: { draftId: draft.id, body: text } })
				.then((next) => {
					if (live) setChecks(next);
				})
				.finally(() => {
					if (live) setChecking(false);
				});
		}, RECHECK_MS);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [text, draft.id, draft.body, draft.checks]);

	const send = useMutation({
		mutationFn: (): Promise<ApproveResult> =>
			approveDraft({
				data: {
					draftId: draft.id,
					...(text !== draft.body ? { body: text } : {}),
				},
			}),
		onSuccess: (result) => {
			if (result.ok) {
				onDone({
					kind: "sent",
					draftId: draft.id,
					undoUntil: result.undoUntil,
				});
				return;
			}
			setRefusal(
				result.reason === "numbers"
					? `Not sent: the text states ${result.matched.join(", ")}, a number about you.`
					: "Not sent: this Draft was already sent or ignored.",
			);
		},
		onError: () => setRefusal("Could not send. Try again."),
	});
	const ignore = useMutation({
		mutationFn: () => ignoreDraft({ data: { draftId: draft.id } }),
		onSuccess: (result) => {
			if (result.ok) onDone({ kind: "ignored", draftId: draft.id });
			else setRefusal("This Draft was already sent or ignored.");
		},
	});

	const cancel = useMutation({
		mutationFn: () => cancelAutoProbe({ data: { draftId: draft.id } }),
		onSuccess: async (result) => {
			if (!result.ok) setRefusal("This Auto Probe is no longer scheduled.");
			await queryClient.invalidateQueries({ queryKey: inboxKeys.all });
		},
		onError: () => setRefusal("Could not cancel. Try again."),
	});

	const sending = draft.state === "sending";
	const scheduled =
		draft.state === "waiting" && draft.autoSendAt !== null
			? draft.autoSendAt
			: null;
	const allOk = checks.every((c) => c.ok);
	const busy = send.isPending || ignore.isPending || cancel.isPending;
	const canSend = !sending && !busy && !checking && allOk && text.trim() !== "";

	function toggleEdit() {
		// An edit is never overtaken by the scheduled send of the old text.
		if (!editing && scheduled) cancel.mutate();
		setEditing((on) => !on);
		if (!editing) requestAnimationFrame(() => area.current?.focus());
	}

	return (
		<section aria-labelledby={`${ids}-h`} className="mt-5">
			<div className="rounded-xl bg-muted p-3.5 md:p-5" data-testid="draft">
				<div className="flex items-center justify-between gap-3">
					<h3 id={`${ids}-h`} className="font-heading text-base font-semibold">
						Draft
					</h3>
					<b className="font-heading text-primary">
						{draftKindName(draft.kind)}
					</b>
				</div>
				{scheduled ? (
					<div
						data-testid="auto-probe"
						className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-card py-1 pr-1 pl-3"
					>
						<p className="font-semibold text-primary" suppressHydrationWarning>
							{sendsAtLabel(scheduled, timeZone)}
						</p>
						<button
							type="button"
							className="min-h-10 rounded-lg px-3 font-semibold hover:text-primary hover:shadow-[inset_0_0_0_1px_var(--primary)]"
							onClick={() => cancel.mutate()}
							disabled={busy}
						>
							{cancel.isPending ? "Cancelling" : "Cancel"}
						</button>
					</div>
				) : null}
				{draft.state === "failed" && draft.sendError ? (
					<p
						role="alert"
						className="mt-2 text-sm font-semibold text-destructive"
					>
						Not sent: {draft.sendError}
					</p>
				) : null}
				{editing ? (
					<textarea
						ref={area}
						aria-label="Draft text"
						data-testid="draft-body"
						className="my-3 block min-h-56 w-full resize-y rounded-lg border border-border bg-card p-2.5 leading-relaxed"
						value={text}
						onChange={(e) => setText(e.target.value)}
						maxLength={10_000}
					/>
				) : (
					<div
						data-testid="draft-body"
						className="my-2.5 whitespace-pre-wrap leading-[1.5] [overflow-wrap:anywhere] md:my-4 md:leading-[1.58]"
					>
						{text}
					</div>
				)}
				<ul
					data-testid="draft-checks"
					aria-live="polite"
					className="grid gap-x-3.5 gap-y-1 text-xs md:flex md:flex-wrap"
				>
					{checks.map((check) => (
						<li
							key={check.id}
							data-ok={check.ok}
							className={
								check.ok ? "text-primary" : "font-semibold text-destructive"
							}
						>
							{check.ok ? "✓ " : "× "}
							{check.label}
							{!check.ok && check.detail.length > 0
								? `: ${check.detail.join(", ")}`
								: ""}
						</li>
					))}
				</ul>
				{refusal ? (
					<p
						role="alert"
						className="mt-2 text-sm font-semibold text-destructive"
					>
						{refusal}
					</p>
				) : null}
			</div>
			<div
				data-testid="draft-bar"
				className="fixed inset-x-0 bottom-[var(--ui-tabbar-height)] z-10 border-t border-border bg-card px-3.5 pt-2 pb-3 md:static md:mt-4 md:border-0 md:bg-transparent md:p-0"
			>
				<p className="mb-2 truncate text-xs text-muted-foreground md:hidden">
					Comp · <span className="font-semibold text-foreground">{comp}</span>
				</p>
				{sending ? (
					<SendingNote />
				) : (
					<div className="flex items-center gap-2 md:gap-3.5">
						<button
							type="button"
							className="min-h-12 flex-1 rounded-xl bg-primary px-4 font-semibold text-primary-foreground hover:brightness-110 disabled:cursor-default disabled:opacity-45 md:min-h-11 md:min-w-28 md:flex-none"
							disabled={!canSend}
							onClick={() => send.mutate()}
						>
							{send.isPending ? "Sending" : "Send ↗"}
						</button>
						<button
							type="button"
							className="min-h-12 flex-1 rounded-xl border border-border bg-card px-4 font-semibold hover:text-primary hover:shadow-[inset_0_0_0_1px_var(--primary)] md:min-h-11 md:min-w-28 md:flex-none"
							aria-pressed={editing}
							onClick={toggleEdit}
							disabled={busy}
						>
							{editing ? "Done" : "Edit"}
						</button>
						<button
							type="button"
							className="min-h-12 flex-1 rounded-xl border border-border bg-card px-4 font-semibold hover:text-primary hover:shadow-[inset_0_0_0_1px_var(--primary)] md:ml-auto md:min-h-11 md:min-w-28 md:flex-none"
							onClick={() => ignore.mutate()}
							disabled={busy}
						>
							Ignore
						</button>
					</div>
				)}
			</div>
		</section>
	);
}

/** A Draft approved and on its way; the toast carries Undo while the hold lasts. */
function SendingNote() {
	return (
		<p className="flex min-h-12 items-center font-semibold text-primary">
			Sending
		</p>
	);
}
