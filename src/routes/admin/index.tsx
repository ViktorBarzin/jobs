import { createFileRoute } from "@tanstack/react-router";

import { AdminUsage } from "#/components/admin-usage";

/**
 * The Admin's Usage screen (`adminUsage`: counts only, no other User's
 * content). It keeps the `admin-home` test id the plumbing tests use.
 */
export const Route = createFileRoute("/admin/")({
	component: AdminUsage,
});
