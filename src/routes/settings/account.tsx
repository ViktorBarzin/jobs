import { createFileRoute } from "@tanstack/react-router";

import { DeleteAccount } from "#/components/account";

/** Settings, Account: delete the account (`account.delete`). */
export const Route = createFileRoute("/settings/account")({
	component: DeleteAccount,
});
