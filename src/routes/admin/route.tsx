import { createFileRoute, Outlet } from "@tanstack/react-router";

import { PageTitle } from "#/components/shell/page-title";
import { SubNav } from "#/components/shell/sub-nav";
import { getAdminOverview } from "#/server/access.functions";

const TABS = [
	{ to: "/admin", label: "Usage" },
	{ to: "/admin/sources", label: "Job Sources" },
	{ to: "/admin/ops", label: "Ops" },
] as const;

/**
 * The Admin's pages (`access.single-admin`). The admin check runs on the
 * server inside getAdminOverview and again in every admin server function;
 * anyone else sees its "admins only" error.
 */
export const Route = createFileRoute("/admin")({
	loader: () => getAdminOverview(),
	component: AdminLayout,
	errorComponent: ({ error }) => (
		<>
			<PageTitle title="Admin" />
			<p role="alert">
				{error instanceof Error ? error.message : String(error)}
			</p>
		</>
	),
});

function AdminLayout() {
	return (
		<>
			<PageTitle title="Admin" />
			<SubNav label="Admin" tabs={TABS} />
			<Outlet />
		</>
	);
}
