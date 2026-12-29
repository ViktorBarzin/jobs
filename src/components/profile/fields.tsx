/** Form pieces: a label above its control, a hint under it, from the library's Field. */
import {
	cn,
	Field,
	FieldDescription,
	FieldLabel,
	Input,
} from "@viktorbarzin/ui";
import type { ReactNode } from "react";

export function FormField({
	id,
	label,
	hint,
	className,
	children,
}: {
	id: string;
	label: ReactNode;
	hint?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	return (
		<Field className={cn("min-w-0 gap-1.5", className)}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			{children}
			{hint ? (
				<FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>
			) : null}
		</Field>
	);
}

/** A private value's tag, as the Market's "Floor · private". */
export function PrivateTag() {
	return (
		<span className="ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-primary">
			private
		</span>
	);
}

/** A native <select> in the library Input's look (the library has no native select). */
export const selectClass =
	"h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 md:text-sm dark:bg-input/30";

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
		<FormField
			id={id}
			label="Time zone"
			hint="Auto Probes send weekdays 08:00 to 19:00 here."
		>
			<Input
				id={id}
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
		</FormField>
	);
}
