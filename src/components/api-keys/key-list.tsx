/**
 * The User's API Keys (`apikey.list`, `apikey.revoke`): name, hint, kind,
 * created, last used and expiry, and Revoke. Never the key itself.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card } from "@viktorbarzin/ui";
import type { ApiKeyView } from "#/lib/api-keys";
import { apiKeyKeys } from "#/lib/query-keys";
import { revokeApiKey } from "#/server/agent/api-keys.functions";
import { KIND_NAMES } from "./new-key-dialog";

function day(iso: string): string {
	return new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium" });
}

function lastUsed(iso: string | null): string {
	if (!iso) return "Never used";
	return `Last used ${new Date(iso).toLocaleString("en-GB", {
		dateStyle: "medium",
		timeStyle: "short",
	})}`;
}

type State = "active" | "expired" | "revoked";

function stateOf(key: ApiKeyView, now: number): State {
	if (key.revokedAt) return "revoked";
	if (key.expiresAt && new Date(key.expiresAt).getTime() <= now)
		return "expired";
	return "active";
}

function KeyRow({ apiKey, now }: { apiKey: ApiKeyView; now: number }) {
	const queryClient = useQueryClient();
	const revoke = useMutation({
		mutationFn: () => revokeApiKey({ data: { id: apiKey.id } }),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: apiKeyKeys.all }),
	});
	const state = stateOf(apiKey, now);
	return (
		<li
			className={`flex flex-col gap-3 border-b border-border px-5 py-4 last:border-b-0 md:flex-row md:items-center md:justify-between ${
				state === "active" ? "" : "opacity-60"
			}`}
			data-testid="api-key-row"
			data-name={apiKey.name}
			data-state={state}
		>
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-2">
					<b className="min-w-0 break-all font-heading text-lg">
						{apiKey.name}
					</b>
					<span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-semibold text-primary">
						{KIND_NAMES[apiKey.kind]}
					</span>
					{state === "active" ? null : (
						<span
							className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground"
							data-testid="api-key-state"
						>
							{state === "revoked" ? "Revoked" : "Expired"}
						</span>
					)}
				</div>
				<p className="mt-1 font-mono text-xs text-muted-foreground">
					{apiKey.hint}...
				</p>
				<p className="text-sm text-muted-foreground">
					Created {day(apiKey.createdAt)} · {lastUsed(apiKey.lastUsedAt)} ·{" "}
					{apiKey.expiresAt
						? `${state === "expired" ? "Expired" : "Expires"} ${day(apiKey.expiresAt)}`
						: "Never expires"}
				</p>
			</div>
			{state === "revoked" ? null : (
				<div className="flex flex-col items-start gap-1 md:items-end">
					<Button
						variant="outline"
						size="sm"
						aria-label={`Revoke ${apiKey.name}`}
						onClick={() => revoke.mutate()}
						disabled={revoke.isPending}
					>
						{revoke.isPending ? "Revoking..." : "Revoke"}
					</Button>
					{revoke.isError ? (
						<span role="alert" className="text-xs text-destructive">
							Could not revoke it.
						</span>
					) : null}
				</div>
			)}
		</li>
	);
}

export function KeyList({ keys }: { keys: ApiKeyView[] }) {
	if (keys.length === 0)
		return (
			<Card className="gap-0 p-6" data-testid="api-key-none">
				<h2 className="font-heading text-lg font-semibold mb-1">API Keys</h2>
				<p className="text-muted-foreground">None yet.</p>
			</Card>
		);
	const now = Date.now();
	return (
		<Card className="gap-0 overflow-hidden py-0" data-testid="api-key-list">
			<h2 className="font-heading text-lg font-semibold px-5 pt-5 pb-1">
				API Keys
			</h2>
			<ul>
				{keys.map((key) => (
					<KeyRow key={key.id} apiKey={key} now={now} />
				))}
			</ul>
		</Card>
	);
}
