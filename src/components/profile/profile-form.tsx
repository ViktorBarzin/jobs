/**
 * The Profile form (`profile.fields`, `draft.probe-template`,
 * `profile.probe-topics`, `autoprobe.time-zone`): level, current pay, the
 * private Floor, target locations (`profile.location-search`), stack, time zone, the Probe Topics and
 * the Probe Reply template, which the model follows and which is the Draft
 * when the model's text is refused (`draft.probe-template`). Used by
 * onboarding and Settings. A template
 * without `{topics}` shows a warning while editing and still saves
 * (`draft.topics-placeholder`); an own topic line the server refuses shows
 * under that line.
 */
import {
	Button,
	Input,
	NativeSelect,
	NativeSelectOption,
	Textarea,
} from "@viktorbarzin/ui";
import { type FormEvent, useId, useState } from "react";
import { PlaceField } from "#/components/places/place-field";
import { LEVELS } from "#/lib/levels";
import type { PlaceView } from "#/lib/places";
import { DEFAULT_PROBE_TEMPLATE, templateGaps } from "#/lib/probe-template";
import type { ProbeTopics, RefusedTopicLine } from "#/lib/probe-topics";
import type { Profile } from "#/server/profile/profile.functions";
import { type ProfileInput, profileInput } from "#/server/profile/schemas";
import {
	FormField,
	formatPounds,
	PrivateTag,
	parsePounds,
	TimeZoneField,
} from "./fields";
import { FloorField } from "./floor-field";
import { ProbeTopicsField } from "./probe-topics-field";

export type ProfileFormValues = Omit<ProfileInput, "digestEnabled">;

const formSchema = profileInput.omit({ digestEnabled: true });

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
	const [places, setPlaces] = useState<PlaceView[]>(initial.targetPlaces);
	const [stack, setStack] = useState(initial.stack.join(", "));
	const [template, setTemplate] = useState(initial.probeTemplate);
	const [topics, setTopics] = useState<ProbeTopics>(initial.probeTopics);
	const [timeZone, setTimeZone] = useState(initial.timeZone);
	const [problem, setProblem] = useState<string | null>(null);
	const missing = templateGaps(template);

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
			targetPlaces: places.map((p) => p.id),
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
			<div className="grid gap-5 md:grid-cols-3">
				<FormField id={`${id}-level`} label="Level">
					<NativeSelect
						id={`${id}-level`}
						className="w-full"
						value={level}
						onChange={(e) => setLevel(e.target.value)}
						required={requireLevel}
					>
						<NativeSelectOption value="">Choose a level</NativeSelectOption>
						{LEVELS.map((l) => (
							<NativeSelectOption key={l.slug} value={l.slug}>
								{l.displayName}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</FormField>
				<FormField
					id={`${id}-pay`}
					label={
						<>
							Current pay
							<PrivateTag />
						</>
					}
					hint="Yearly total in GBP."
				>
					<Input
						id={`${id}-pay`}
						inputMode="numeric"
						autoComplete="off"
						placeholder="£ a year"
						value={currentPay}
						onChange={(e) => setCurrentPay(e.target.value)}
					/>
				</FormField>
				<FloorField
					value={floor}
					onChange={setFloor}
					stored={initial.floorGbp !== null}
				/>
			</div>

			<PlaceField
				label="Target locations"
				value={places}
				onChange={setPlaces}
				hint="A city or country means office or hybrid there."
			/>

			<div className="grid gap-5 md:grid-cols-2">
				<FormField id={`${id}-stack`} label="Stack" hint="Comma separated.">
					<Input
						id={`${id}-stack`}
						autoComplete="off"
						value={stack}
						onChange={(e) => setStack(e.target.value)}
					/>
				</FormField>
				<TimeZoneField
					id={`${id}-tz`}
					value={timeZone}
					onChange={setTimeZone}
				/>
			</div>

			<ProbeTopicsField value={topics} onChange={setTopics} refused={refused} />

			<FormField
				id={`${id}-template`}
				label="Probe Reply template"
				hint={
					<>
						The model writes each Probe Reply in this voice and shape, asking
						only what the mail left open. If its text is refused, this template
						is the Draft, with <code>{"{recruiter_first_name}"}</code>,{" "}
						<code>{"{role_title}"}</code>, <code>{"{company}"}</code>,{" "}
						<code>{"{user_first_name}"}</code> and <code>{"{topics}"}</code>,
						your Probe Topics, filled in.{" "}
						{template !== DEFAULT_PROBE_TEMPLATE ? (
							<button
								type="button"
								className="font-semibold text-primary underline underline-offset-4"
								onClick={() => setTemplate(DEFAULT_PROBE_TEMPLATE)}
							>
								Use the default
							</button>
						) : null}
					</>
				}
			>
				<Textarea
					id={`${id}-template`}
					className="h-auto min-h-[320px] py-2 leading-relaxed"
					value={template}
					onChange={(e) => setTemplate(e.target.value)}
				/>
			</FormField>
			{missing.length > 0 ? (
				<output
					className="block rounded-lg bg-muted px-4 py-3 text-sm"
					data-testid="template-warning"
				>
					Your template does not ask about{" "}
					{missing.map((t) => t.label).join("; ")}.
				</output>
			) : null}

			{problem ? (
				<p role="alert" className="text-sm font-semibold text-destructive">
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
