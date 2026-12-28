/**
 * The Profile form (`profile.fields`, `draft.probe-template`,
 * `profile.probe-topics`, `autoprobe.time-zone`): level, current pay, the
 * private Floor, target locations, stack, time zone, the Probe Topics and
 * the Probe Reply template. Used by onboarding and Settings. A template
 * without `{topics}` shows a warning while editing and still saves
 * (`draft.topics-placeholder`); an own topic line the server refuses shows
 * under that line.
 */
import { type FormEvent, useId, useState } from "react";

import { Button } from "#/components/ui/button";
import { LEVELS } from "#/lib/levels";
import { LOCATION_BUCKETS, locationName } from "#/lib/location";
import { DEFAULT_PROBE_TEMPLATE, templateGaps } from "#/lib/probe-template";
import type { ProbeTopics, RefusedTopicLine } from "#/lib/probe-topics";
import type { Profile } from "#/server/profile/profile.functions";
import { type ProfileInput, profileInput } from "#/server/profile/schemas";
import {
	controlClass,
	Field,
	formatPounds,
	PrivateTag,
	parsePounds,
	TimeZoneField,
} from "./fields";
import { FloorField } from "./floor-field";
import { ProbeTopicsField } from "./probe-topics-field";

export type ProfileFormValues = Omit<ProfileInput, "digestEnabled">;

const formSchema = profileInput.omit({ digestEnabled: true });

function locationOptions(saved: string[]): string[] {
	const named = LOCATION_BUCKETS.map((b) => b.slug as string);
	return [...named, ...saved.filter((s) => !named.includes(s))];
}

export function ProfileForm({
	initial,
	submitLabel,
	pending,
	requireLevel,
	refused,
	onSubmit,
}: {
	initial: Profile;
	submitLabel: string;
	pending: boolean;
	/** Onboarding: a Profile is "filled in" once it has a level. */
	requireLevel: boolean;
	/** Own Probe Topic lines the last save refused. */
	refused?: readonly RefusedTopicLine[];
	onSubmit: (values: ProfileFormValues) => void;
}) {
	const id = useId();
	const [level, setLevel] = useState<string>(initial.level ?? "");
	const [currentPay, setCurrentPay] = useState(
		formatPounds(initial.currentPayGbp),
	);
	const [floor, setFloor] = useState(formatPounds(initial.floorGbp));
	const [locations, setLocations] = useState<string[]>(initial.targetLocations);
	const [stack, setStack] = useState(initial.stack.join(", "));
	const [template, setTemplate] = useState(initial.probeTemplate);
	const [topics, setTopics] = useState<ProbeTopics>(initial.probeTopics);
	const [timeZone, setTimeZone] = useState(initial.timeZone);
	const [problem, setProblem] = useState<string | null>(null);
	const missing = templateGaps(template);

	function toggleLocation(slug: string, on: boolean) {
		setLocations((list) =>
			on ? [...list, slug] : list.filter((item) => item !== slug),
		);
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		const pay = parsePounds(currentPay);
		const floorGbp = parsePounds(floor);
		if (pay === "invalid") return setProblem("Current pay is not an amount.");
		if (floorGbp === "invalid")
			return setProblem("The Floor is not an amount.");
		if (requireLevel && level === "") return setProblem("Choose your level.");
		const values = {
			level: level === "" ? null : level,
			currentPayGbp: pay,
			floorGbp,
			targetLocations: locations,
			stack: stack
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean),
			probeTemplate: template,
			timeZone,
			probeTopics: topics,
		};
		const parsed = formSchema.safeParse(values);
		if (!parsed.success) {
			const issue = parsed.error.issues[0];
			return setProblem(
				issue
					? `${issue.path.join(" ")} ${issue.message}`.trim()
					: "Check the form.",
			);
		}
		setProblem(null);
		// Blank own lines are dropped: the lines on screen are the lines
		// sent, so a refused line's number matches what the User sees.
		if (parsed.data.probeTopics) setTopics(parsed.data.probeTopics);
		onSubmit(parsed.data);
	}

	return (
		<form className="flex flex-col gap-5" onSubmit={submit} noValidate>
			<div className="grid gap-5 desk:grid-cols-3">
				<Field id={`${id}-level`} label="Level">
					<select
						id={`${id}-level`}
						className={controlClass}
						value={level}
						onChange={(e) => setLevel(e.target.value)}
						required={requireLevel}
					>
						<option value="">Choose a level</option>
						{LEVELS.map((l) => (
							<option key={l.slug} value={l.slug}>
								{l.displayName}
							</option>
						))}
					</select>
				</Field>
				<Field
					id={`${id}-pay`}
					label={
						<>
							Current pay
							<PrivateTag />
						</>
					}
					hint="Yearly total in GBP."
				>
					<input
						id={`${id}-pay`}
						className={controlClass}
						inputMode="numeric"
						autoComplete="off"
						placeholder="£ a year"
						value={currentPay}
						onChange={(e) => setCurrentPay(e.target.value)}
					/>
				</Field>
				<FloorField
					value={floor}
					onChange={setFloor}
					stored={initial.floorGbp !== null}
				/>
			</div>

			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1.5 text-[13px] font-semibold text-mut">
					Target locations
				</legend>
				<div className="flex flex-wrap gap-2">
					{locationOptions(initial.targetLocations).map((slug) => {
						const on = locations.includes(slug);
						return (
							<label
								key={slug}
								className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold ${
									on ? "border-a bg-wash text-a" : "border-line bg-paper"
								}`}
							>
								<input
									type="checkbox"
									className="accent-a"
									checked={on}
									onChange={(e) => toggleLocation(slug, e.target.checked)}
								/>
								{locationName(slug)}
							</label>
						);
					})}
				</div>
			</fieldset>

			<div className="grid gap-5 desk:grid-cols-2">
				<Field id={`${id}-stack`} label="Stack" hint="Comma separated.">
					<input
						id={`${id}-stack`}
						className={controlClass}
						autoComplete="off"
						value={stack}
						onChange={(e) => setStack(e.target.value)}
					/>
				</Field>
				<TimeZoneField
					id={`${id}-tz`}
					value={timeZone}
					onChange={setTimeZone}
				/>
			</div>

			<ProbeTopicsField value={topics} onChange={setTopics} refused={refused} />

			<Field
				id={`${id}-template`}
				label="Probe Reply template"
				hint={
					<>
						Fills in <code>{"{recruiter_first_name}"}</code>,{" "}
						<code>{"{role_title}"}</code>, <code>{"{company}"}</code>,{" "}
						<code>{"{user_first_name}"}</code> and <code>{"{topics}"}</code>,
						your Probe Topics.{" "}
						{template !== DEFAULT_PROBE_TEMPLATE ? (
							<button
								type="button"
								className="font-semibold text-a underline-offset-4 hover:underline"
								onClick={() => setTemplate(DEFAULT_PROBE_TEMPLATE)}
							>
								Use the default
							</button>
						) : null}
					</>
				}
			>
				<textarea
					id={`${id}-template`}
					className={`${controlClass} h-auto min-h-[320px] py-2 font-body leading-relaxed`}
					value={template}
					onChange={(e) => setTemplate(e.target.value)}
				/>
			</Field>
			{missing.length > 0 ? (
				<output
					className="block rounded-lg bg-wash px-4 py-3 text-sm"
					data-testid="template-warning"
				>
					Your template does not ask about{" "}
					{missing.map((t) => t.label).join("; ")}.
				</output>
			) : null}

			{problem ? (
				<p role="alert" className="text-sm font-semibold text-bad">
					{problem}
				</p>
			) : null}
			<div>
				<Button type="submit" size="lg" disabled={pending}>
					{pending ? "Saving..." : submitLabel}
				</Button>
			</div>
		</form>
	);
}
