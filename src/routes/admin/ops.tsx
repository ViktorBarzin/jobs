import { createFileRoute } from "@tanstack/react-router";

import { AdminOps } from "#/components/admin-ops/admin-ops";
import {
	adminRekeyCredentials,
	adminSyncChangedetection,
} from "#/server/legacy/admin-ops.functions";

/**
 * Admin Operations: credential rekey (`mailbox.encrypted-credentials`)
 * and the changedetection sync (`jobs.sources`). The admin layout checks
 * the Admin on load; each server function checks again (`access.single-admin`).
 */
export const Route = createFileRoute("/admin/ops")({
	component: AdminOpsPage,
});

function AdminOpsPage() {
	return (
		<AdminOps
			rekey={() => adminRekeyCredentials()}
			sync={() => adminSyncChangedetection()}
		/>
	);
}
