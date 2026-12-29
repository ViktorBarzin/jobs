import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import { KeyList } from "#/components/api-keys/key-list";
import { NewKeyDialog } from "#/components/api-keys/new-key-dialog";
import { apiKeyKeys } from "#/lib/query-keys";
import { listApiKeys } from "#/server/agent/api-keys.functions";

/** Settings, API Keys (spec 003 `apikey.*`): make, list and revoke API Keys. */
export const Route = createFileRoute("/settings/api-keys")({
	component: ApiKeysSettings,
});

function ApiKeysSettings() {
	const keys = useQuery({
		queryKey: apiKeyKeys.all,
		queryFn: () => listApiKeys(),
	});
	return (
		<div className="flex flex-col gap-5">
			<p className="max-w-prose text-sm text-muted-foreground">
				Keys for your own agents, over MCP or REST.{" "}
				<Link to="/agents" className="font-semibold text-primary underline">
					How to connect
				</Link>
			</p>
			<NewKeyDialog />
			{keys.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : keys.isError ? (
				<p role="alert">Could not load your API Keys.</p>
			) : (
				<KeyList keys={keys.data} />
			)}
		</div>
	);
}
