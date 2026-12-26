/**
 * The Floor on the User's own Profile (`profile.floor-private`): labelled
 * private, and once set it stays hidden until "Show my Floor", as on the
 * Market screen. Before the reveal nothing on the page hints at the amount.
 */
import { useState } from "react";

import { Button } from "#/components/ui/button";
import { controlClass, PrivateTag } from "./fields";

export function FloorField({
	value,
	onChange,
	stored,
}: {
	value: string;
	onChange: (value: string) => void;
	/** A Floor is saved already: start hidden. */
	stored: boolean;
}) {
	const [revealed, setRevealed] = useState(!stored);
	return (
		<div className="flex flex-col gap-1.5" data-testid="floor-field">
			<div className="flex items-center justify-between gap-3">
				<label
					htmlFor="profile-floor"
					className="text-[13px] font-semibold text-mut"
				>
					Floor
					<PrivateTag />
				</label>
				{stored ? (
					<Button
						type="button"
						variant="link"
						className="h-5 p-0 text-[13px]"
						onClick={() => setRevealed((r) => !r)}
						aria-expanded={revealed}
						aria-controls="profile-floor"
					>
						{revealed ? "Hide my Floor" : "Show my Floor"}
					</Button>
				) : null}
			</div>
			{revealed ? (
				<input
					id="profile-floor"
					className={controlClass}
					inputMode="numeric"
					autoComplete="off"
					placeholder="£ a year"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					aria-describedby="profile-floor-hint"
				/>
			) : (
				<p
					className="flex h-10 items-center rounded-lg border border-dashed border-line px-3 text-mut"
					data-testid="floor-hidden"
				>
					Hidden
				</p>
			)}
			<p id="profile-floor-hint" className="text-xs text-mut">
				The lowest total yearly pay you would move for, in GBP. Only you see it.
				Jobs uses it to choose a Follow-up Reply; no Draft, Digest or Market
				figure ever states it.
			</p>
		</div>
	);
}
