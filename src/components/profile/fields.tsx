/** Form pieces in the Tide look: a label above its control, a hint under it. */
import type { ReactNode } from "react";

export function Field({
	id,
	label,
	hint,
	children,
}: {
	id: string;
	label: ReactNode;
	hint?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={id} className="text-[13px] font-semibold text-mut">
				{label}
			</label>
			{children}
			{hint ? (
				<p id={`${id}-hint`} className="text-xs text-mut">
					{hint}
				</p>
			) : null}
		</div>
	);
}

/** A private value's tag, as the Market's "Floor · private". */
export function PrivateTag() {
	return (
		<span className="ml-1.5 rounded-full bg-wash px-2 py-0.5 text-[11px] font-semibold text-a">
			private
		</span>
	);
}

export const controlClass =
	"h-10 w-full rounded-lg border border-line bg-paper px-3 text-[15px] text-ink outline-none focus-visible:border-a focus-visible:ring-[3px] focus-visible:ring-a/30";

/** "182000" or "" to a number of pounds, or null; "182k" and "£182,000" read too. */
export function parsePounds(raw: string): number | null | "invalid" {
	const text = raw
		.trim()
		.toLowerCase()
		.replace(/[£,\s]/g, "");
	if (text === "") return null;
	const match = /^(\d+(?:\.\d+)?)(k?)$/.exec(text);
	if (!match?.[1]) return "invalid";
	const value = Number(match[1]) * (match[2] === "k" ? 1000 : 1);
	return Math.round(value);
}

export function formatPounds(value: number | null): string {
	return value === null ? "" : String(value);
}

/** IANA zones the browser knows, for the time zone suggestions; empty where unsupported. */
function knownTimeZones(): string[] {
	try {
		return Intl.supportedValuesOf("timeZone");
	} catch {
		return [];
	}
}

/**
 * The Profile's time zone (spec 002 `autoprobe.time-zone`): an IANA name,
 * with the browser's zones as suggestions. Auto Probes send Monday to
 * Friday, 08:00 to 19:00, in it.
 */
export function TimeZoneField({
	id,
	value,
	onChange,
}: {
	id: string;
	value: string;
	onChange: (value: string) => void;
}) {
	const listId = `${id}-zones`;
	return (
		<Field
			id={id}
			label="Time zone"
			hint="Auto Probes send weekdays 08:00 to 19:00 here."
		>
			<input
				id={id}
				className={controlClass}
				autoComplete="off"
				spellCheck={false}
				list={listId}
				placeholder="Europe/London"
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
			<datalist id={listId}>
				{knownTimeZones().map((zone) => (
					<option key={zone} value={zone} />
				))}
			</datalist>
		</Field>
	);
}
