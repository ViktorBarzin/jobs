/**
 * The User's Connected Mailboxes: status, last check, History Scan, and
 * Disconnect (`mailbox.disconnect`). No secret ever reaches this screen.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { Button } from "#/components/ui/button";
import { mailboxKeys, meKeys } from "#/lib/query-keys";
import {
	disconnectMailbox,
	type MailboxView,
	startHistoryScan,
} from "#/server/mail/mailboxes.functions";

const STATUS: Record<MailboxView["status"], { label: string; tone: string }> = {
	connected: { label: "Connected", tone: "bg-chip text-a" },
	error: { label: "Needs attention", tone: "bg-[#fde8e4] text-bad" },
	disconnected: { label: "Disconnected", tone: "bg-wash text-mut" },
};

function months(n: number): string {
	return n === 1 ? "1 month" : `${n} months`;
}

function historyLine(box: MailboxView): string {
	switch (box.historyState) {
		case "skipped":
			return "History Scan skipped: only new mail is read.";
		case "not_started":
			return `History Scan of ${months(box.historyMonths)} queued.`;
		case "running":
			return `History Scan of ${months(box.historyMonths)} running.`;
		case "done":
			return `History Scan of ${months(box.historyMonths)} done.`;
		case "failed":
			return "History Scan stopped before the end.";
	}
}

function when(iso: string | null): string {
	if (!iso) return "Not checked yet";
	return `Checked ${new Date(iso).toLocaleString("en-GB", {
		dateStyle: "medium",
		timeStyle: "short",
	})}`;
}

function useRefresh() {
	const queryClient = useQueryClient();
	return () =>
		Promise.all(
			[mailboxKeys.all, meKeys.all].map((queryKey) =>
				queryClient.invalidateQueries({ queryKey }),
			),
		);
}

function ScanAgain({ box }: { box: MailboxView }) {
	const refresh = useRefresh();
	const [range, setRange] = useState<1 | 3 | 6 | 12>(3);
	const start = useMutation({
		mutationFn: () => startHistoryScan({ data: { id: box.id, months: range } }),
		onSuccess: refresh,
	});
	return (
		<div className="flex flex-wrap items-center gap-2">
			<label className="sr-only" htmlFor={`scan-range-${box.id}`}>
				History Scan range for {box.address}
			</label>
			<select
				id={`scan-range-${box.id}`}
				className="h-9 rounded-lg border border-line bg-paper px-2 text-sm"
				value={range}
				onChange={(e) => setRange(Number(e.target.value) as 1 | 3 | 6 | 12)}
			>
				{[1, 3, 6, 12].map((m) => (
					<option key={m} value={m}>
						{months(m)}
					</option>
				))}
			</select>
			<Button
				variant="outline"
				size="sm"
				onClick={() => start.mutate()}
				disabled={start.isPending}
			>
				{start.isPending ? "Starting..." : "Start History Scan"}
			</Button>
			{start.isError ? (
				<span role="alert" className="text-xs text-bad">
					Could not start it.
				</span>
			) : null}
		</div>
	);
}

function MailboxRow({ box }: { box: MailboxView }) {
	const refresh = useRefresh();
	const disconnect = useMutation({
		mutationFn: () => disconnectMailbox({ data: { id: box.id } }),
		onSuccess: refresh,
	});
	const status = STATUS[box.status];
	const canScan =
		box.status === "connected" &&
		(box.historyState === "skipped" ||
			box.historyState === "done" ||
			box.historyState === "failed");
	return (
		<li
			className="flex flex-col gap-3 border-b border-line px-5 py-4 last:border-b-0 desk:flex-row desk:items-start desk:justify-between"
			data-testid="mailbox-row"
			data-address={box.address}
		>
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-2">
					<b className="min-w-0 break-all font-head text-lg">{box.address}</b>
					<span className="rounded-full bg-wash px-2 py-0.5 text-[11px] font-semibold text-mut">
						{box.kind === "gmail" ? "Gmail" : "IMAP and SMTP"}
					</span>
					<span
						className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${status.tone}`}
						data-testid="mailbox-status"
					>
						{status.label}
					</span>
				</div>
				{box.statusDetail && box.status !== "connected" ? (
					<p className="mt-1 text-sm text-bad">{box.statusDetail}</p>
				) : null}
				{box.status === "disconnected" ? (
					<p className="mt-1 text-sm text-mut">
						Its password or Google access is deleted. Connect it again below to
						read it.
					</p>
				) : (
					<>
						<p className="mt-1 text-sm" data-testid="mailbox-history">
							{historyLine(box)}
						</p>
						<p className="text-xs text-mut">{when(box.lastPolledAt)}</p>
					</>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-2 desk:justify-end">
				{canScan ? <ScanAgain box={box} /> : null}
				{box.status !== "disconnected" ? (
					<Button
						variant="outline"
						size="sm"
						onClick={() => disconnect.mutate()}
						disabled={disconnect.isPending}
					>
						{disconnect.isPending ? "Disconnecting..." : "Disconnect"}
					</Button>
				) : null}
			</div>
		</li>
	);
}

export function MailboxList({ boxes }: { boxes: MailboxView[] }) {
	if (boxes.length === 0)
		return (
			<Card className="p-6" data-testid="mailbox-none">
				<h2 className="mb-1">Connected Mailboxes</h2>
				<p className="text-mut">
					None yet. Connect Gmail or any mailbox by IMAP and SMTP below; Jobs
					reads it every 5 minutes for recruiter mail.
				</p>
			</Card>
		);
	return (
		<Card className="overflow-hidden" data-testid="mailbox-list">
			<h2 className="px-5 pt-5 pb-1">Connected Mailboxes</h2>
			<ul>
				{boxes.map((box) => (
					<MailboxRow key={box.id} box={box} />
				))}
			</ul>
		</Card>
	);
}
