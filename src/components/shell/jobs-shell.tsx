/**
 * Jobs inside the library's App shell: a sidebar on a desk, a tab bar on a
 * phone, one nav list for both. One realtime stream per tab lives here, so
 * every screen's queries are invalidated by other tabs' writes.
 *
 * A screen with its own fixed bottom bar (the Draft's Send/Edit/Ignore on a
 * phone) sits it at `bottom: var(--ui-tabbar-height)`, above the tab bar.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useRealtimeInvalidation } from "@viktorbarzin/realtime/react";
import { AppShell, type NavItem } from "@viktorbarzin/ui/shell";
import {
	BriefcaseIcon,
	ChartColumnIcon,
	InboxIcon,
	SettingsIcon,
	ShieldIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { app } from "#/app.config";
import { AppLink } from "#/components/app-link";

export interface ShellUser {
	username: string | null;
	admin: boolean;
	realtime: boolean;
	signOutUrl: string | null;
}

/** The app's navigation; the Inbox is also current on a thread's page. */
function navItems(pathname: string, admin: boolean): NavItem[] {
	const items: (NavItem & { prefixes?: string[] })[] = [
		{ label: "Inbox", icon: InboxIcon, to: "/", prefixes: ["/inbox"] },
		{ label: "Roles", icon: BriefcaseIcon, to: "/roles" },
		{ label: "Market", icon: ChartColumnIcon, to: "/market" },
		{ label: "Settings", icon: SettingsIcon, to: "/settings" },
		...(admin ? [{ label: "Admin", icon: ShieldIcon, to: "/admin" }] : []),
	];
	return items.map(({ prefixes = [], ...item }) => ({
		...item,
		active:
			item.to === "/"
				? pathname === "/" || prefixes.some((p) => pathname.startsWith(p))
				: pathname === item.to || pathname.startsWith(`${item.to}/`),
	}));
}

export function JobsShell({
	user,
	children,
}: {
	user: ShellUser;
	children: ReactNode;
}) {
	const queryClient = useQueryClient();
	useRealtimeInvalidation({ queryClient, enabled: user.realtime });
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	return (
		<AppShell
			appName={app.displayName}
			nav={navItems(pathname, user.admin)}
			LinkComponent={AppLink}
			sidebarFooter={
				<div className="flex min-w-0 flex-col gap-1 px-2 text-sm group-data-[collapsible=icon]:hidden">
					<span
						className="truncate text-muted-foreground"
						data-testid="username"
						title={user.username ?? ""}
					>
						{user.username}
					</span>
					{user.signOutUrl ? (
						<a
							className="font-medium underline-offset-4 hover:underline"
							href={user.signOutUrl}
						>
							Sign out
						</a>
					) : null}
				</div>
			}
		>
			{/* The shell's inset is the page's one <main>; this only pads it. */}
			<div className="mx-auto w-full max-w-[1320px] px-4 pt-4 pb-8 md:px-6 md:pt-6">
				{children}
			</div>
		</AppShell>
	);
}
