/**
 * The History Scan range (`history.range-choice`, `history.skip`): 1, 3, 6
 * or 12 months back, 3 by default, or no History Scan at all.
 */
import { Label, RadioGroup, RadioGroupItem } from "@viktorbarzin/ui";

export const RANGE_CHOICES = [
	{ months: 1, label: "1 month" },
	{ months: 3, label: "3 months" },
	{ months: 6, label: "6 months" },
	{ months: 12, label: "12 months" },
	{ months: 0, label: "Skip" },
] as const;

export type RangeMonths = (typeof RANGE_CHOICES)[number]["months"];

export function HistoryRange({
	name,
	value,
	onChange,
}: {
	/** The radio group's name; unique per form. */
	name: string;
	value: RangeMonths;
	onChange: (months: RangeMonths) => void;
}) {
	return (
		<fieldset>
			<legend className="mb-1.5 text-[13px] font-semibold text-muted-foreground">
				History Scan
			</legend>
			<RadioGroup
				name={name}
				className="flex flex-wrap gap-x-5 gap-y-3 max-md:gap-y-7"
				value={value}
				onValueChange={(next) => onChange(next as RangeMonths)}
			>
				{RANGE_CHOICES.map((choice) => (
					<Label key={choice.months}>
						<RadioGroupItem value={choice.months} />
						{choice.label}
					</Label>
				))}
			</RadioGroup>
			<p className="mt-1.5 text-xs text-muted-foreground">
				{value === 0 ? "New mail only." : "Drafts only for the last 14 days."}
			</p>
		</fieldset>
	);
}
