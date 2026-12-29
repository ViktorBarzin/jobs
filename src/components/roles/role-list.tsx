/**
 * Roles as the Tide mock lays them out: a table on a desk, one card per
 * Role on a phone. Each Role: company, title, location, remote policy,
 * level, pay when known, Job Source, and its age as the link out.
 */
import { levelName } from "#/lib/levels";
import type { RoleView } from "#/server/roles/roles.functions";
import { ageText, payText, remoteText, sourceName } from "./format";

const COLUMNS =
	"lg:grid lg:grid-cols-[1.2fr_2fr_1fr_.9fr_.7fr_1.15fr_1.2fr_.55fr] lg:gap-2";

export function RoleList({ roles, now }: { roles: RoleView[]; now: Date }) {
	return (
		<div className="rounded-xl lg:bg-card lg:ring-1 ring-foreground/10">
			<div
				aria-hidden="true"
				className={`hidden border-border border-b px-3.5 py-3 text-[12px] text-muted-foreground ${COLUMNS}`}
			>
				<span>Company</span>
				<span>Role</span>
				<span>Location</span>
				<span>Remote</span>
				<span>Level</span>
				<span>Pay</span>
				<span>Job Source</span>
				<span>Age</span>
			</div>
			<ul data-testid="roles-list">
				{roles.map((role) => (
					<RoleRow key={role.id} role={role} now={now} />
				))}
			</ul>
		</div>
	);
}

function RoleRow({ role, now }: { role: RoleView; now: Date }) {
	const pay = payText(role.pay);
	const age = ageText(new Date(role.firstSeenAt), now);
	return (
		<li
			data-testid="role-row"
			className={`mb-3 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl bg-card p-4 text-[14px] ring-1 ring-foreground/10 lg:mb-0 lg:ring-0 lg:items-center lg:rounded-none lg:border-border lg:border-b lg:px-3.5 lg:py-3 lg:last:border-b-0 ${COLUMNS}`}
		>
			<b
				className="w-full min-w-0 truncate font-heading text-[16px] lg:w-auto lg:text-[14px]"
				data-testid="role-company"
			>
				{role.company}
			</b>
			<span className="w-full min-w-0 lg:w-auto" data-testid="role-title">
				{role.title}
			</span>
			<span className="min-w-0 truncate" data-testid="role-location">
				{role.location || "Not stated"}
			</span>
			<span
				className={role.remotePolicy ? "" : "text-muted-foreground"}
				data-testid="role-remote"
			>
				{remoteText(role.remotePolicy)}
			</span>
			<span data-testid="role-level">{levelName(role.level)}</span>
			<strong
				className={`font-heading ${pay ? "" : "font-normal text-muted-foreground"}`}
				data-testid="role-pay"
			>
				{pay ? pay.main : "not stated"}
				{pay?.stated ? (
					<small className="block text-[12px] font-normal text-muted-foreground">
						{pay.stated}
					</small>
				) : null}
			</strong>
			<span className="text-muted-foreground lg:text-foreground">
				{sourceName(role.source)}
			</span>
			<a
				className="ml-auto font-semibold text-primary underline underline-offset-4 lg:ml-0"
				href={role.applyUrl}
				target="_blank"
				rel="noopener noreferrer"
				data-testid="role-apply"
				aria-label={`Apply: ${role.title} at ${role.company}`}
			>
				<span suppressHydrationWarning>{age}</span> ↗
			</a>
		</li>
	);
}
