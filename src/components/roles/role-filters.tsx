/**
 * The Roles filters: inline above the list on a desk; on a phone a
 * "Filters" button opens them as a sheet from the bottom, closed by
 * "Show Roles" (Tide mock). Location is the Profile's target Places,
 * anywhere, or Places chosen with the Place search (`jobs.place-match`).
 */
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

const SELECT =
	"h-10 min-w-0 rounded-card border border-line bg-paper px-2.5 font-semibold text-ink";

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
					className="fixed inset-0 z-30 bg-black/40 desk:hidden"
					onClick={onClose}
				/>
			) : null}
			<search
				aria-label="Filter Roles"
				data-testid="roles-filters"
				className={`${open ? "fixed inset-x-0 bottom-0 z-40 grid max-h-[90dvh] gap-4 overflow-y-auto rounded-t-card bg-paper p-5 pb-[calc(20px+env(safe-area-inset-bottom))] shadow-[0_-8px_30px_#0f467322]" : "hidden"} desk:static desk:z-auto desk:max-h-none desk:overflow-visible desk:mb-5 desk:flex desk:flex-wrap desk:items-center desk:gap-3.5 desk:rounded-none desk:bg-transparent desk:p-0 desk:shadow-none`}
			>
				<label
					className="flex items-center justify-between gap-2 text-[13px] text-mut desk:justify-start"
					htmlFor={`${id}-q`}
				>
					Search
					<input
						id={`${id}-q`}
						type="search"
						value={value.q}
						placeholder="Company or title"
						onChange={(e) => set("q", e.target.value)}
						className="h-10 w-48 min-w-0 rounded-card border border-line bg-paper px-3 text-[15px] text-ink"
					/>
				</label>
				<label
					className="flex items-center justify-between gap-2 text-[13px] text-mut desk:justify-start"
					htmlFor={`${id}-loc`}
				>
					Location
					<select
						id={`${id}-loc`}
						value={value.location}
						onChange={(e) => {
							const next = e.target.value;
							set(
								"location",
								next === "any" || next === "places" ? next : "profile",
							);
						}}
						className={SELECT}
					>
						<option value="profile">My Profile's locations</option>
						<option value="any">Any location</option>
						<option value="places">Choose places</option>
					</select>
				</label>
				{value.location === "places" ? (
					<div className="desk:w-full desk:max-w-xl">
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
					className="flex items-center justify-between gap-2 text-[13px] text-mut desk:justify-start"
					htmlFor={`${id}-level`}
				>
					Level
					<select
						id={`${id}-level`}
						value={value.level}
						onChange={(e) => {
							const next = LEVELS.find((l) => l.slug === e.target.value);
							set("level", next ? next.slug : "any");
						}}
						className={SELECT}
					>
						<option value="any">Any level</option>
						{LEVELS.map((l) => (
							<option key={l.slug} value={l.slug}>
								{l.displayName}
							</option>
						))}
					</select>
				</label>
				<label className="flex items-center justify-between gap-2 text-[13px] text-mut desk:justify-start">
					Remote only
					<input
						type="checkbox"
						checked={value.remoteOnly}
						onChange={(e) => set("remoteOnly", e.target.checked)}
						className="size-5 accent-a"
					/>
				</label>
				<label className="flex items-center justify-between gap-2 text-[13px] text-mut desk:justify-start">
					Has pay
					<input
						type="checkbox"
						checked={value.withPayOnly}
						onChange={(e) => set("withPayOnly", e.target.checked)}
						className="size-5 accent-a"
					/>
				</label>
				<button
					type="button"
					onClick={onClose}
					className="h-12 rounded-card bg-a font-semibold text-on desk:hidden"
				>
					Show Roles
				</button>
			</search>
		</>
	);
}
