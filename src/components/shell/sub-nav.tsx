import { Link } from "@tanstack/react-router";

/** A screen's tabs (Settings, Admin). */
export function SubNav({
	label,
	tabs,
}: {
	label: string;
	tabs: readonly { to: string; label: string }[];
}) {
	return (
		<nav aria-label={label} className="mb-5 overflow-x-auto">
			<ul className="flex gap-1.5">
				{tabs.map((tab) => (
					<li key={tab.to}>
						<Link
							to={tab.to}
							activeOptions={{ exact: true }}
							className="block whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold text-muted-foreground hover:text-primary data-[status=active]:bg-primary data-[status=active]:text-primary-foreground"
						>
							{tab.label}
						</Link>
					</li>
				))}
			</ul>
		</nav>
	);
}
