/**
 * The Probe Topics tick list (`profile.probe-topics`): the 12 catalogue
 * topics and up to 5 own lines, shown next to the Probe Reply template in
 * Settings and onboarding, and in the Setup Interview proposal
 * (`interview.topics-card`). The pay band is ticked and cannot be unticked.
 * Controlled: the form owns the value and sends it through
 * `probeTopicsInput`; the server's numbers guard answers `refused`.
 */
import { Input } from "@viktorbarzin/ui";
import { useId } from "react";

import {
	MAX_OWN_TOPIC_CHARS,
	MAX_OWN_TOPICS,
	PAY_BAND_TOPIC,
	PROBE_TOPICS,
	type ProbeTopicId,
	type ProbeTopics,
	type RefusedTopicLine,
} from "#/lib/probe-topics";

/** One key per own-line slot: lines are edited in place, never reordered. */
const OWN_SLOTS = Array.from(
	{ length: MAX_OWN_TOPICS },
	(_, i) => `own-${i + 1}`,
);

function sentence(label: string): string {
	return label.charAt(0).toUpperCase() + label.slice(1);
}

export function ProbeTopicsField({
	value,
	onChange,
	refused = [],
}: {
	value: ProbeTopics;
	onChange: (value: ProbeTopics) => void;
	/** Own lines the last save refused; `index` is the line's place in `value.own`. */
	refused?: readonly RefusedTopicLine[];
}) {
	const id = useId();
	const ticked = new Set<ProbeTopicId>([PAY_BAND_TOPIC, ...value.ticked]);
	// One empty line to type into, while there is room for another.
	const lines =
		value.own.length < MAX_OWN_TOPICS ? [...value.own, ""] : value.own;

	function tick(topic: ProbeTopicId, on: boolean) {
		const next = new Set(ticked);
		if (on) next.add(topic);
		else next.delete(topic);
		onChange({
			...value,
			ticked: PROBE_TOPICS.map((t) => t.id).filter((t) => next.has(t)),
		});
	}

	function setLine(index: number, text: string) {
		const own = [...lines];
		own[index] = text;
		// The trailing empty line is not part of the value.
		onChange({
			...value,
			own: own.length > 0 && own.at(-1) === "" ? own.slice(0, -1) : own,
		});
	}

	return (
		<fieldset className="flex flex-col gap-3" data-testid="probe-topics">
			<legend className="mb-1.5 text-[13px] font-semibold text-muted-foreground">
				Probe Topics
			</legend>
			<p className="text-xs text-muted-foreground">
				What your Probe Reply asks, one bullet each where the template has{" "}
				<code>{"{topics}"}</code>.
			</p>
			<div className="grid gap-2 md:grid-cols-2">
				{PROBE_TOPICS.map((topic) => {
					const always = topic.id === PAY_BAND_TOPIC;
					const on = ticked.has(topic.id);
					return (
						<label
							key={topic.id}
							className={`flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-[15px] ${
								on ? "border-primary bg-muted" : "border-border bg-card"
							} ${always ? "cursor-default" : "cursor-pointer hover:border-primary/50"}`}
						>
							<input
								type="checkbox"
								className="size-4 shrink-0 accent-primary"
								checked={on}
								disabled={always}
								aria-describedby={always ? `${id}-always` : undefined}
								onChange={(e) => tick(topic.id, e.target.checked)}
							/>
							<span className="flex-1">{sentence(topic.label)}</span>
							{always ? (
								<span
									id={`${id}-always`}
									className="shrink-0 text-xs font-semibold text-muted-foreground"
								>
									Always asked
								</span>
							) : null}
						</label>
					);
				})}
			</div>
			<div className="flex flex-col gap-2">
				<p className="text-[13px] font-semibold text-muted-foreground">
					Your own topics
				</p>
				{OWN_SLOTS.slice(0, lines.length).map((slot, index) => {
					const line = lines[index] ?? "";
					const problem = refused.find((r) => r.index === index);
					return (
						<div key={slot} className="flex flex-col gap-1">
							<Input
								className="h-11"
								aria-label={`Own topic ${index + 1}`}
								aria-invalid={problem ? true : undefined}
								aria-describedby={problem ? `${id}-own-${index}` : undefined}
								placeholder="e.g. whether the team works in Rust"
								maxLength={MAX_OWN_TOPIC_CHARS}
								autoComplete="off"
								value={line}
								onChange={(e) => setLine(index, e.target.value)}
							/>
							{problem ? (
								<p
									id={`${id}-own-${index}`}
									role="alert"
									className="text-sm font-semibold text-destructive"
								>
									{problem.message}
								</p>
							) : null}
						</div>
					);
				})}
				<p className="text-xs text-muted-foreground">
					Up to {MAX_OWN_TOPICS} lines of {MAX_OWN_TOPIC_CHARS} characters. No
					numbers about you: they go to every recruiter.
				</p>
			</div>
		</fieldset>
	);
}
