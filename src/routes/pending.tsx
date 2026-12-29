import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button, buttonVariants, cn } from "@viktorbarzin/ui";
import { useState } from "react";
import { app } from "#/app.config";
import { getAccessStatus, recheckAccess } from "#/server/access.functions";

/**
 * A signed-in account that is not a member yet. Sign-up is open, so this
 * is a homelab account that never enrolled in Jobs (research R3): the Admin
 * adds it by hand. On Cloud the edge decides who gets in, so the page sends
 * people home.
 */
export const Route = createFileRoute("/pending")({
	loader: async () => {
		const status = await getAccessStatus({ data: { returnTo: "/pending" } });
		if (status.cloud) throw redirect({ to: "/" });
		return status;
	},
	component: PendingPage,
});

function PendingPage() {
	const status = Route.useLoaderData();
	const router = useRouter();
	const [checking, setChecking] = useState(false);
	const [stillWaiting, setStillWaiting] = useState(false);

	async function checkAgain() {
		setChecking(true);
		const next = await recheckAccess();
		setChecking(false);
		setStillWaiting(!next.member);
		await router.invalidate();
	}

	return (
		<main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6">
			<h1 className="font-heading tracking-tight text-2xl font-semibold">
				{app.displayName}
			</h1>
			{!status.signedIn ? (
				<>
					<p className="text-muted-foreground">
						Sign in to use {app.displayName}.
					</p>
					<a
						href={status.signInUrl}
						className={cn(buttonVariants(), "self-start")}
					>
						Sign in
					</a>
				</>
			) : status.member ? (
				<>
					<p data-testid="access-granted">
						You have access, {status.username}.
					</p>
					<a href="/" className={cn(buttonVariants(), "self-start")}>
						Open {app.displayName}
					</a>
				</>
			) : (
				<>
					<p data-testid="access-pending">
						<strong>{status.username}</strong> has no access yet. Ask the Admin,
						then check again.
					</p>
					{status.requestedAt ? (
						<p className="text-sm text-muted-foreground">
							Requested {new Date(status.requestedAt).toLocaleString()}
						</p>
					) : null}
					{stillWaiting ? (
						<output className="text-sm text-muted-foreground">
							Not approved yet.
						</output>
					) : null}
					<div className="flex gap-3">
						<Button onClick={checkAgain} disabled={checking}>
							{checking ? "Checking..." : "Check again"}
						</Button>
					</div>
				</>
			)}
		</main>
	);
}
