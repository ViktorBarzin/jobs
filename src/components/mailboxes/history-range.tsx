/**
 * The History Scan range (`history.range-choice`, `history.skip`): 1, 3, 6
 * or 12 months back, 3 by default, or no History Scan at all.
 */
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
			<legend className="mb-1.5 text-[13px] font-semibold text-mut">
				History Scan
			</legend>
			<div className="flex flex-wrap gap-2">
				{RANGE_CHOICES.map((choice) => (
					<label
						key={choice.months}
						className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-a/30 ${
							value === choice.months
								? "border-a bg-wash text-a"
								: "border-line bg-paper"
						}`}
					>
						<input
							type="radio"
							name={name}
							className="accent-a"
							value={choice.months}
							checked={value === choice.months}
							onChange={() => onChange(choice.months)}
						/>
						{choice.label}
					</label>
				))}
			</div>
			<p className="mt-1.5 text-xs text-mut">
				{value === 0
					? "Only mail that arrives from now on is read."
					: `Reads the last ${value === 1 ? "month" : `${value} months`} once. Every Recruiter Thread in range adds its Comp Points; Drafts are made only for threads from the last 14 days.`}
			</p>
		</fieldset>
	);
}
