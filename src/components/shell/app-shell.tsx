/**
 * The app shell (Tide): a navy rail on the left on a desk, a top bar plus a
 * thumb-reachable tab bar under 850 px. One realtime stream per tab lives
 * here, so every screen's queries are invalidated by other tabs' writes.
 *
 * A screen with its own fixed bottom bar (the Draft's Send/Edit/Ignore on a
 * phone) sits it at `bottom: var(--shell-bottom)`, above the tab bar.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useRealtimeInvalidation } from "@viktorbarzin/realtime/react";
import type { ReactNode } from "react";

import { app } from "#/app.config";
import {
	AdminIcon,
	InboxIcon,
	MarketIcon,
	RailArt,
	RolesIcon,
	SettingsIcon,
	WaveMark,
} from "./icons";

export interface ShellUser {
	username: string | null;
	admin: boolean;
	realtime: boolean;
	signOutUrl: string | null;
}

interface NavItem {
	to: "/" | "/roles" | "/market" | "/settings" | "/admin";
	label: string;
	icon: () => ReactNode;
	/** Also active under these path prefixes. */
	prefixes: string[];
}

const NAV: NavItem[] = [
	{ to: "/", label: "Inbox", icon: InboxIcon, prefixes: ["/inbox"] },
	{ to: "/roles", label: "Roles", icon: RolesIcon, prefixes: [] },
	{ to: "/market", label: "Market", icon: MarketIcon, prefixes: [] },
	{ to: "/settings", label: "Settings", icon: SettingsIcon, prefixes: [] },
];
const ADMIN: NavItem = {
	to: "/admin",
	label: "Admin",
	icon: AdminIcon,
	prefixes: [],
};

function isActive(item: NavItem, pathname: string): boolean {
	if (item.to === "/")
		return (
			pathname === "/" || item.prefixes.some((p) => pathname.startsWith(p))
		);
	return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export function AppShell({
	user,
	children,
}: {
	user: ShellUser;
	children: ReactNode;
}) {
	const queryClient = useQueryClient();
	useRealtimeInvalidation({ queryClient, enabled: user.realtime });
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	const items = user.admin ? [...NAV, ADMIN] : NAV;

	return (
		<div className="min-h-dvh desk:pl-48">
			<header className="relative flex h-16 items-center justify-between gap-3 overflow-hidden bg-rail px-3.5 text-rail-ink desk:fixed desk:inset-y-0 desk:left-0 desk:h-dvh desk:w-48 desk:flex-col desk:items-stretch desk:justify-start desk:gap-11 desk:px-5 desk:py-9">
				<Link
					to="/"
					className="flex shrink-0 items-center gap-2 font-head text-[23px] font-bold desk:text-[30px]"
				>
					<WaveMark size={26} />
					<span>{app.displayName}</span>
				</Link>
				<nav
					aria-label="Main"
					className="fixed inset-x-0 bottom-0 z-20 border-t border-white/10 bg-rail pb-[env(safe-area-inset-bottom)] desk:static desk:z-auto desk:border-0 desk:bg-transparent desk:p-0"
				>
					<ul className="flex h-16 items-stretch justify-around desk:h-auto desk:flex-col desk:gap-2">
						{items.map((item) => {
							const active = isActive(item, pathname);
							return (
								<li key={item.to} className="flex flex-1 desk:flex-none">
									<Link
										to={item.to}
										aria-current={active ? "page" : undefined}
										data-testid={`nav-${item.label.toLowerCase()}`}
										className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-[12px] font-semibold transition-colors desk:flex-row desk:justify-start desk:gap-3 desk:px-4 desk:py-2.5 desk:text-[15px] ${
											active
												? "text-rail-wave desk:bg-a desk:text-on"
												: "text-rail-mut hover:text-rail-ink"
										}`}
									>
										{item.icon()}
										<span>{item.label}</span>
									</Link>
								</li>
							);
						})}
					</ul>
				</nav>
				<div className="relative z-10 flex min-w-0 items-center gap-3 text-sm desk:mt-auto desk:flex-col desk:items-start desk:gap-1">
					<span
						className="min-w-0 max-w-[45vw] truncate text-rail-mut desk:max-w-full"
						data-testid="username"
						title={user.username ?? ""}
					>
						{user.username}
					</span>
					{user.signOutUrl ? (
						<a
							className="shrink-0 font-semibold text-rail-ink underline-offset-4 hover:underline"
							href={user.signOutUrl}
						>
							Sign out
						</a>
					) : null}
				</div>
				<RailArt />
			</header>
			<main
				id="main"
				className="mx-auto max-w-[1320px] px-3.5 pt-4 pb-[calc(var(--shell-bottom)+24px)] desk:px-9 desk:pt-8 desk:pb-16"
			>
				{children}
			</main>
		</div>
	);
}

/** A screen's title row, as in the mock: heading, then a chip or a note. */
export function PageTitle({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<div className="mb-4 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 desk:mb-6">
			<h1>{title}</h1>
			{children}
		</div>
	);
}

/** A white card on the mist, as the mock's queue, reader and tables. */
export function Card({
	children,
	className = "",
	...rest
}: { children: ReactNode; className?: string } & Record<
	`data-${string}`,
	string
>) {
	return (
		<section
			className={`rounded-card bg-paper shadow-[0_6px_24px_#0f467309] ${className}`}
			{...rest}
		>
			{children}
		</section>
	);
}
