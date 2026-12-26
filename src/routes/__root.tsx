import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	Outlet,
	redirect,
	Scripts,
	useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { app } from "#/app.config";
import { AppShell } from "#/components/shell/app-shell";
import { Landing, PlainPage } from "#/components/shell/landing";
import { Telemetry } from "#/components/telemetry";
import { getShellStatus, type ShellStatus } from "#/server/access.functions";
import { getTelemetrySettings } from "#/server/telemetry.functions";
import appCss from "../styles.css?url";

interface RouterContext {
	queryClient: QueryClient;
}

/** Shown to anyone, signed in or not: Google needs a public privacy URL, and agents read /agents signed out. */
const PUBLIC_PATHS = ["/privacy", "/goodbye", "/pending", "/agents"];
/** Outside the shell's navigation: the sign-up path and the way out. */
const PLAIN_PATHS = [...PUBLIC_PATHS, "/onboarding"];

function under(pathname: string, paths: string[]): boolean {
	return paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The route guard (`access.privacy-page`): a signed-out visitor sees the
 * sign-in page, a signed-in person who is not a member waits on /pending,
 * and a member who has not accepted the privacy page goes there first.
 * Server functions check access again on their own; this only steers.
 */
export const Route = createRootRouteWithContext<RouterContext>()({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{
				name: "viewport",
				content: "width=device-width, initial-scale=1, viewport-fit=cover",
			},
			{ name: "theme-color", content: "#092d60" },
			{ title: app.displayName },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", href: "/favicon.ico" },
		],
	}),
	beforeLoad: async ({ location }): Promise<{ shell: ShellStatus }> => {
		const shell = await getShellStatus({ data: { returnTo: location.href } });
		const path = location.pathname;
		if (shell.signedIn && !shell.member && !shell.cloud && path !== "/pending")
			throw redirect({ to: "/pending" });
		if (shell.member && !shell.privacyAccepted && !under(path, PUBLIC_PATHS))
			throw redirect({ to: "/privacy" });
		return { shell };
	},
	// Telemetry settings, once per document load (sign-in reloads the page).
	loader: () => getTelemetrySettings(),
	staleTime: Number.POSITIVE_INFINITY,
	shellComponent: RootDocument,
	component: Root,
});

function Root() {
	const { shell } = Route.useRouteContext();
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	let page: ReactNode;
	if (under(pathname, PLAIN_PATHS))
		page = (
			<PlainPage>
				<Outlet />
			</PlainPage>
		);
	else if (!shell.signedIn) page = <Landing signInUrl={shell.signInUrl} />;
	else
		page = (
			<AppShell
				user={{
					username: shell.username,
					admin: shell.admin,
					realtime: shell.realtime,
					signOutUrl: shell.signOutUrl,
				}}
			>
				<Outlet />
			</AppShell>
		);
	return (
		<>
			<Telemetry settings={Route.useLoaderData()} />
			{page}
		</>
	);
}

function RootDocument({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}
