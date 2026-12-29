/**
 * Admin Operations (`/admin/ops`): re-encrypt the stored credentials with
 * the current key, and create the missing changedetection.io watches. Each
 * is one button that shows what the server did. The actions come in as
 * props, so tests drive the screen without a server.
 */
import { useMutation } from "@tanstack/react-query";
import { Button, Card } from "@viktorbarzin/ui";
import type { ReactNode } from "react";

export interface RekeyResult {
	rewritten: number;
	remainingOnOldKey: number;
}

export interface SyncResult {
	created: number;
	existing: number;
	/** Existing watches rewritten to notify Jobs (the legacy URL). */
	updated: number;
}

export interface AdminOpsActions {
	rekey: () => Promise<RekeyResult>;
	sync: () => Promise<SyncResult>;
}

const plural = (n: number, one: string, many: string) =>
	`${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

function errorText(error: unknown): string {
	return error instanceof Error && error.message
		? error.message
		: "Something went wrong. Try again.";
}

function Operation<T>({
	id,
	title,
	children,
	action,
	busyLabel,
	run,
	describe,
}: {
	id: string;
	title: string;
	children: ReactNode;
	action: string;
	busyLabel: string;
	run: () => Promise<T>;
	describe: (result: T) => string;
}) {
	const op = useMutation({ mutationFn: run });
	return (
		<Card className="gap-0 p-5 md:p-6" data-testid={`op-${id}`}>
			<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between md:gap-8">
				<div className="max-w-[60ch]">
					<h2
						id={`op-${id}-title`}
						className="font-heading text-lg font-semibold"
					>
						{title}
					</h2>
					<div className="mt-1.5 space-y-1.5 text-sm text-muted-foreground">
						{children}
					</div>
				</div>
				<Button
					type="button"
					className="w-full md:w-auto"
					aria-describedby={`op-${id}-title`}
					disabled={op.isPending}
					onClick={() => op.mutate()}
				>
					{op.isPending ? busyLabel : action}
				</Button>
			</div>
			<div aria-live="polite" className="empty:hidden mt-4">
				{op.isSuccess ? (
					<p
						className="rounded-lg bg-muted px-3.5 py-2.5 text-sm font-semibold tabular-nums"
						data-testid={`op-${id}-result`}
					>
						{describe(op.data)}
					</p>
				) : null}
				{op.isError ? (
					<p role="alert" className="text-sm font-semibold text-destructive">
						{errorText(op.error)}
					</p>
				) : null}
			</div>
		</Card>
	);
}

export function AdminOps({ rekey, sync }: AdminOpsActions) {
	return (
		<div className="flex flex-col gap-4">
			<Operation
				id="rekey"
				title="Re-encrypt credentials"
				action="Re-encrypt now"
				busyLabel="Re-encrypting..."
				run={rekey}
				describe={(r) =>
					`Rewrote ${plural(r.rewritten, "credential", "credentials")}. ${plural(
						r.remainingOnOldKey,
						"credential is",
						"credentials are",
					)} still on the old key.`
				}
			>
				<p>Run after the encryption key changes.</p>
			</Operation>
			<Operation
				id="cdio"
				title="Sync changedetection watches"
				action="Sync watches"
				busyLabel="Syncing..."
				run={sync}
				describe={(r) =>
					`Created ${plural(r.created, "watch", "watches")}. ${plural(
						r.existing,
						"was",
						"were",
					)} already there.${
						r.updated > 0
							? ` ${plural(r.updated, "was", "were")} moved from an old URL to Jobs.`
							: ""
					}`
				}
			>
				<p>Creates missing careers-page watches in changedetection.io.</p>
			</Operation>
		</div>
	);
}
