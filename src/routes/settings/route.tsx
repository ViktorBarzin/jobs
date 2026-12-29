import { createFileRoute, Outlet } from "@tanstack/react-router";

import { PageTitle } from "#/components/shell/page-title";
import { SubNav } from "#/components/shell/sub-nav";

const TABS = [
	{ to: "/settings/profile", label: "Profile" },
	{ to: "/settings/brief", label: "Brief" },
	{ to: "/settings/llm", label: "LLM Key" },
	{ to: "/settings/mailboxes", label: "Mailboxes" },
	{ to: "/settings/api-keys", label: "API Keys" },
	{ to: "/settings/account", label: "Account" },
] as const;

/** Settings: Profile, Brief, LLM Key, Connected Mailboxes, API Keys and Account, as tabs. */
export const Route = createFileRoute("/settings")({
	component: SettingsLayout,
});

function SettingsLayout() {
	return (
		<>
			<PageTitle title="Settings" />
			<SubNav label="Settings" tabs={TABS} />
			<Outlet />
		</>
	);
}
