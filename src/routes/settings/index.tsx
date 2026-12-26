import { createFileRoute, redirect } from "@tanstack/react-router";

/** /settings opens on the Profile. */
export const Route = createFileRoute("/settings/")({
	beforeLoad: () => {
		throw redirect({ to: "/settings/profile" });
	},
});
