import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { HouseModel, LlmKeyPanel } from "#/components/profile/llm-key-panel";
import { meKeys } from "#/lib/query-keys";
import { getMe } from "#/server/me.functions";

/**
 * Settings, LLM Key (`llm.user-key`, `llm.admin-house-model`,
 * `llm.no-key-no-mail`): the Admin sees "House model" instead of the form.
 */
export const Route = createFileRoute("/settings/llm")({
	component: LlmSettings,
});

function LlmSettings() {
	const me = useQuery({ queryKey: meKeys.all, queryFn: () => getMe() });
	if (me.isPending) return <p className="text-muted-foreground">Loading...</p>;
	if (me.isError) return <p role="alert">Could not load your settings.</p>;
	return me.data.llm === "house" ? <HouseModel /> : <LlmKeyPanel />;
}
