/**
 * The Roles filters: inline above the list on a desk; on a phone a
 * "Filters" button opens them as a sheet from the bottom, closed by
 * "Show Roles" (Tide mock). Location is the Profile's target Places,
 * anywhere, or Places chosen with the Place search (`jobs.place-match`).
 */
import { NativeSelect, NativeSelectOption } from "@viktorbarzin/ui";
import { useId } from "react";

import { PlaceField } from "#/components/places/place-field";
import { LEVELS, type LevelSlug } from "#/lib/levels";
import type { PlaceView } from "#/lib/places";

/** `profile`: the Profile's target Places; `any`: everywhere; `places`: those in `places`. */
export type LocationChoice = "profile" | "any" | "places";

export interface RoleFilterState {
	q: string;
	location: LocationChoice;
	places: PlaceView[];
	level: LevelSlug | "any";
	remoteOnly: boolean;
	withPayOnly: boolean;
}

export const DEFAULT_FILTERS: RoleFilterState = {
	q: "",
	location: "profile",
	places: [],
	level: "any",
	remoteOnly: false,
	withPayOnly: false,
};

/** The `listJobs` input for these filters. */
export function filterInput(state: RoleFilterState): {
	q?: string;
	locations?: string[];
	levels?: LevelSlug[];
	remoteOnly?: boolean;
	withPayOnly?: boolean;
} {
	return {
		...(state.q.trim() ? { q: state.q.trim() } : {}),
		...(state.location === "any"
			? { locations: [] }
			: state.location === "places" && state.places.length > 0
				? { locations: state.places.map((p) => p.id) }
				: {}),
		...(state.level === "any" ? {} : { levels: [state.level] }),
		...(state.remoteOnly ? { remoteOnly: true } : {}),
		...(state.withPayOnly ? { withPayOnly: true } : {}),
	};
}

export function RoleFilters({
	value,
	onChange,
	open,
	onClose,
}: {
	value: RoleFilterState;
	onChange: (next: RoleFilterState) => void;
	/** The phone sheet is showing. */
	open: boolean;
	onClose: () => void;
}) {
	const id = useId();
	const set = <K extends keyof RoleFilterState>(
		key: K,
		next: RoleFilterState[K],
	) => onChange({ ...value, [key]: next });
	return (
		<>
			{open ? (
				<button
					type="button"
					aria-label="Close filters"
					className="fixed inset-0 z-50 bg-background/60 backdrop-blur-xs md:hidden"
					onClick={onClose}
				/>
			) : null}
			<search
				aria-label="Filter Roles"
				data-testid="roles-filters"
				className={`${open ? "fixed inset-x-0 bottom-0 z-50 grid max-h-[90dvh] gap-4 overflow-y-auto rounded-t-xl bg-card p-5 pb-[calc(20px+env(safe-area-inset-bottom))] shadow-lg" : "hidden"} md:static md:z-auto md:max-h-none md:overflow-visible md:mb-5 md:flex md:flex-wrap md:items-center md:gap-3.5 md:rounded-none md:bg-transparent md:p-0 md:shadow-none`}
			>
				<label
					className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground md:justify-start"
					htmlFor={`${id}-q`}
				>
					Search
					<input
						id={`${id}-q`}
						type="search"
						value={value.q}
						placeholder="Company or title"
						onChange={(e) => set("q", e.target.value)}
						className="h-10 w-48 min-w-0 rounded-xl border border-border bg-card px-3 text-[15px] text-foreground"
					/>
				</label>
				<label
					className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground md:justify-start"
					htmlFor={`${id}-loc`}
				>
					Location
					<NativeSelect
						id={`${id}-loc`}
						value={value.location}
						onChange={(e) => {
							const next = e.target.value;
							set(
								"location",
								next === "any" || next === "places" ? next : "profile",
							);
						}}
						className="min-w-0 text-foreground"
					>
						<NativeSelectOption value="profile">
							My Profile's locations
						</NativeSelectOption>
						<NativeSelectOption value="any">Any location</NativeSelectOption>
						<NativeSelectOption value="places">
							Choose places
						</NativeSelectOption>
					</NativeSelect>
				</label>
				{value.location === "places" ? (
					<div className="md:w-full md:max-w-xl">
						<PlaceField
							label="Places"
							value={value.places}
							onChange={(places) => set("places", places)}
							// Until a chip is chosen, the filter sends no locations.
							hint={
								value.places.length === 0
									? "Until you choose a place, your Profile's places apply."
									: undefined
							}
							testId="roles-places"
						/>
					</div>
				) : null}
				<label
					className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground md:justify-start"
					htmlFor={`${id}-level`}
				>
					Level
					<NativeSelect
						id={`${id}-level`}
						value={value.level}
						onChange={(e) => {
							const next = LEVELS.find((l) => l.slug === e.target.value);
							set("level", next ? next.slug : "any");
						}}
						className="min-w-0 text-foreground"
					>
						<NativeSelectOption value="any">Any level</NativeSelectOption>
						{LEVELS.map((l) => (
							<NativeSelectOption key={l.slug} value={l.slug}>
								{l.displayName}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</label>
				<label className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground md:justify-start">
					Remote only
					<input
						type="checkbox"
						checked={value.remoteOnly}
						onChange={(e) => set("remoteOnly", e.target.checked)}
						className="size-5 accent-primary"
					/>
				</label>
				<label className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground md:justify-start">
					Has pay
					<input
						type="checkbox"
						checked={value.withPayOnly}
						onChange={(e) => set("withPayOnly", e.target.checked)}
						className="size-5 accent-primary"
					/>
				</label>
				<button
					type="button"
					onClick={onClose}
					className="h-12 rounded-xl bg-primary font-semibold text-primary-foreground md:hidden"
				>
					Show Roles
				</button>
			</search>
		</>
	);
}
