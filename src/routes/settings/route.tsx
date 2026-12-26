import { createFileRoute, Outlet } from "@tanstack/react-router";

import { PageTitle } from "#/components/shell/app-shell";
import { SubNav } from "#/components/shell/sub-nav";

const TABS = [
	{ to: "/settings/profile", label: "Profile" },
	{ to: "/settings/llm", label: "LLM Key" },
	{ to: "/settings/mailboxes", label: "Mailboxes" },
	{ to: "/settings/account", label: "Account" },
] as const;

/** Settings: Profile, LLM Key, Connected Mailboxes and Account, as tabs. */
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
