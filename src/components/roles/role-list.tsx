/**
 * Roles as the Tide mock lays them out: a table on a desk, one card per
 * Role on a phone. Each Role: company, title, location, remote policy,
 * level, pay when known, Job Source, and its age as the link out.
 */
import { levelName } from "#/lib/levels";
import type { RoleView } from "#/server/roles/roles.functions";
import { ageText, payText, remoteText, sourceName } from "./format";

const COLUMNS =
	"desk:grid desk:grid-cols-[1.2fr_2fr_1fr_.9fr_.7fr_1.15fr_1.2fr_.55fr] desk:gap-2";

export function RoleList({ roles, now }: { roles: RoleView[]; now: Date }) {
	return (
		<div className="rounded-card desk:bg-paper desk:shadow-[0_6px_24px_#0f467309]">
			<div
				aria-hidden="true"
				className={`hidden border-line border-b px-3.5 py-3 text-[12px] text-mut ${COLUMNS}`}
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
			className={`mb-3 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 rounded-card bg-paper p-4 text-[14px] desk:mb-0 desk:items-center desk:rounded-none desk:border-line desk:border-b desk:px-3.5 desk:py-3 desk:last:border-b-0 ${COLUMNS}`}
		>
			<b
				className="w-full min-w-0 truncate font-head text-[16px] desk:w-auto desk:text-[14px]"
				data-testid="role-company"
			>
				{role.company}
			</b>
			<span className="w-full min-w-0 desk:w-auto" data-testid="role-title">
				{role.title}
			</span>
			<span className="min-w-0 truncate" data-testid="role-location">
				{role.location || "Not stated"}
			</span>
			<span
				className={role.remotePolicy ? "" : "text-mut"}
				data-testid="role-remote"
			>
				{remoteText(role.remotePolicy)}
			</span>
			<span data-testid="role-level">{levelName(role.level)}</span>
			<strong
				className={`font-head ${pay ? "" : "font-normal text-mut"}`}
				data-testid="role-pay"
			>
				{pay ? pay.main : "not stated"}
				{pay?.stated ? (
					<small className="block font-body text-[12px] font-normal text-mut">
						{pay.stated}
					</small>
				) : null}
			</strong>
			<span className="text-mut desk:text-ink">{sourceName(role.source)}</span>
			<a
				className="ml-auto font-semibold text-a underline-offset-4 hover:underline desk:ml-0"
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
