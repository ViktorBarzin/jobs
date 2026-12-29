/**
 * The target-location field (`profile.location-search`): one search box
 * whose matches the server finds (prefix, accents aside), and the chosen
 * Places as removable chips. Settings, onboarding, the Setup Interview
 * proposal and the Roles filter use it. The matches show in the page flow
 * under the box, not as a floating menu, so on a phone the page scrolls
 * them above the on-screen keyboard. Keys: arrows move, Enter adds, Escape
 * closes, Backspace in an empty box removes the last chip.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import {
	GEONAMES_URL,
	MAX_TARGET_PLACES,
	PLACES_ATTRIBUTION,
	type PlaceKind,
	type PlaceView,
} from "#/lib/places";
import { placeKeys } from "#/lib/query-keys";
import { searchPlaces } from "#/server/places/places.functions";

const DEBOUNCE_MS = 150;
/** Below Tailwind's `md`, where the App shell shows the phone tab bar. */
const PHONE_MAX_PX = 768;
const KIND_NAME: Record<PlaceKind, string> = {
	city: "City",
	country: "Country",
	remote: "Remote",
};

function useDebounced(value: string): string {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [value]);
	return settled;
}

export function PlaceField({
	label,
	value,
	onChange,
	max = MAX_TARGET_PLACES,
	hint,
	testId = "place-field",
}: {
	label: string;
	value: readonly PlaceView[];
	onChange: (next: PlaceView[]) => void;
	max?: number;
	hint?: string;
	testId?: string;
}) {
	const id = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [text, setText] = useState("");
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const query = useDebounced(text.trim());
	const full = value.length >= max;
	const results = useQuery({
		queryKey: placeKeys.search(query.toLowerCase()),
		queryFn: () => searchPlaces({ data: { q: query } }),
		enabled: query !== "" && !full,
		staleTime: Number.POSITIVE_INFINITY,
		placeholderData: keepPreviousData,
	});
	const chosen = new Set(value.map((p) => p.id));
	const options =
		query === "" ? [] : (results.data ?? []).filter((p) => !chosen.has(p.id));
	const showList = open && text.trim() !== "" && !full;
	const listId = `${id}-list`;

	useEffect(() => {
		document
			.getElementById(`${id}-opt-${active}`)
			?.scrollIntoView({ block: "nearest" });
	}, [active, id]);

	function add(place: PlaceView) {
		if (chosen.has(place.id) || full) return;
		onChange([...value, place]);
		setText("");
		setActive(0);
		inputRef.current?.focus();
	}

	/**
	 * Leaves the focus where it is: Backspace removes from the box, which
	 * keeps it; a chip's button is a tap that should not raise a phone's
	 * keyboard.
	 */
	function remove(placeId: string) {
		onChange(value.filter((p) => p.id !== placeId));
	}

	function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "ArrowDown" && options.length > 0) {
			event.preventDefault();
			setOpen(true);
			setActive((i) => (i + 1) % options.length);
		} else if (event.key === "ArrowUp" && options.length > 0) {
			event.preventDefault();
			setActive((i) => (i - 1 + options.length) % options.length);
		} else if (event.key === "Enter") {
			// Enter never submits the form from here.
			event.preventDefault();
			// The list can still hold the previous query's matches (kept while
			// the new one loads); Enter adds only a match for what is typed.
			const settled = !results.isPlaceholderData && query === text.trim();
			const pick = options[active];
			if (showList && settled && pick) add(pick);
		} else if (event.key === "Escape") {
			setOpen(false);
		} else if (event.key === "Backspace" && text === "" && value.length > 0) {
			const last = value.at(-1);
			if (last) remove(last.id);
		}
	}

	return (
		<div className="flex flex-col gap-1.5" data-testid={testId}>
			<label
				htmlFor={`${id}-q`}
				className="text-[13px] font-semibold text-muted-foreground"
			>
				{label}
			</label>
			{value.length > 0 ? (
				<ul className="flex flex-wrap gap-2" aria-label={`${label}, chosen`}>
					{value.map((place) => (
						<li
							key={place.id}
							className="flex min-h-11 max-w-full items-center rounded-full border border-primary bg-muted pl-3.5 text-sm font-semibold text-primary"
							data-testid="place-chip"
						>
							<span className="min-w-0 break-words">{place.label}</span>
							<button
								type="button"
								onClick={() => remove(place.id)}
								aria-label={`Remove ${place.label}`}
								className="flex size-11 items-center justify-center rounded-full text-lg leading-none hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/30"
							>
								<span aria-hidden="true">×</span>
							</button>
						</li>
					))}
				</ul>
			) : null}
			<input
				ref={inputRef}
				id={`${id}-q`}
				type="search"
				role="combobox"
				aria-expanded={showList}
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={
					showList && options[active] ? `${id}-opt-${active}` : undefined
				}
				aria-describedby={`${id}-note`}
				autoComplete="off"
				enterKeyHint="search"
				disabled={full}
				placeholder={
					full ? `At most ${max} places` : "City, country or Remote, ..."
				}
				value={text}
				onChange={(e) => {
					setText(e.target.value);
					setActive(0);
					setOpen(true);
				}}
				onFocus={() => {
					setOpen(true);
					// On a phone, lift the box to the top so its matches sit
					// above the on-screen keyboard.
					if (window.innerWidth < PHONE_MAX_PX)
						inputRef.current?.scrollIntoView({
							block: "start",
							behavior: "smooth",
						});
				}}
				onKeyDown={onKeyDown}
				className="h-11 w-full rounded-lg border border-border bg-card px-3 text-base text-foreground outline-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/30 disabled:opacity-60"
			/>
			{showList ? (
				<div
					id={listId}
					role="listbox"
					aria-label={`${label}, matches`}
					className="max-h-[45vh] overflow-y-auto rounded-lg border border-border bg-card py-1 shadow-md"
				>
					{options.length === 0 ? (
						<p className="px-3 py-2.5 text-sm text-muted-foreground">
							{results.isFetching || query !== text.trim()
								? "Searching..."
								: "No place by that name."}
						</p>
					) : (
						options.map((place, i) => (
							<div
								key={place.id}
								id={`${id}-opt-${i}`}
								role="option"
								tabIndex={-1}
								aria-selected={i === active}
								// Keep the focus in the box, so the keyboard stays up.
								onMouseDown={(e) => e.preventDefault()}
								onClick={() => add(place)}
								onKeyDown={(e) => {
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										add(place);
									}
								}}
								onMouseEnter={() => setActive(i)}
								className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 text-[15px] ${
									i === active ? "bg-muted text-primary" : "text-foreground"
								}`}
							>
								<span className="font-semibold">{place.label}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{KIND_NAME[place.kind]}
								</span>
							</div>
						))
					)}
				</div>
			) : null}
			<p id={`${id}-note`} className="text-xs text-muted-foreground">
				{hint ? `${hint} ` : ""}
				<a
					href={GEONAMES_URL}
					target="_blank"
					rel="noreferrer"
					className="underline-offset-4 hover:underline"
				>
					{PLACES_ATTRIBUTION}
				</a>
				.
			</p>
		</div>
	);
}
