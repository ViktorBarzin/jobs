/**
 * The Setup Interview (spec 002 `interview.*`): start, question cards
 * (`interview.cards`), a thinking state that survives a reload
 * (`interview.resume`), a failed round with Retry, and the editable
 * proposal that only Save writes (`interview.proposal`, `interview.save`),
 * with the Probe Topics tick list (`interview.topics-card`).
 * The worker publishes each round; polling while thinking covers a tab with
 * realtime off.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";

import {
	controlClass,
	Field,
	formatPounds,
	parsePounds,
} from "#/components/profile/fields";
import { FloorField } from "#/components/profile/floor-field";
import { ProbeTopicsField } from "#/components/profile/probe-topics-field";
import { Button } from "#/components/ui/button";
import { MAX_BRIEF } from "#/lib/brief";
import type {
	Answer,
	InterviewView,
	ProfileChanges,
	Question,
} from "#/lib/interview";
import { LEVELS } from "#/lib/levels";
import { LOCATION_BUCKETS, locationName } from "#/lib/location";
import { type ProbeTopics, probeTopicsInput } from "#/lib/probe-topics";
import {
	briefKeys,
	interviewKeys,
	jobsKeys,
	meKeys,
	profileKeys,
} from "#/lib/query-keys";
import {
	abandonInterview,
	answerRound,
	getInterview,
	retryRound,
	saveInterview,
	startInterview,
} from "#/server/interview/interview.functions";
import type { Profile } from "#/server/profile/profile.functions";
import { BriefCount } from "./brief-form";

const POLL_MS = 3_000;
/** The "my own answer" choice: no option, the text alone. */
const OWN = -1;

function useInterviewInvalidate() {
	const queryClient = useQueryClient();
	return () => queryClient.invalidateQueries({ queryKey: interviewKeys.all });
}

export function InterviewPanel({
	hasLlm,
	profile,
}: {
	/** `loadMe(...).llm` is not `none` (`interview.needs-llm`). */
	hasLlm: boolean;
	profile: Profile;
}) {
	const interview = useQuery({
		queryKey: interviewKeys.all,
		queryFn: () => getInterview(),
		refetchInterval: (query) =>
			query.state.data?.state === "thinking" ? POLL_MS : false,
	});

	if (interview.isPending) return <p className="text-mut">Loading...</p>;
	if (interview.isError)
		return <p role="alert">Could not load the Setup Interview.</p>;
	const view = interview.data;
	if (!view) return <StartInterview hasLlm={hasLlm} />;
	return (
		<section
			className="flex flex-col gap-4"
			data-testid="interview"
			data-state={view.state}
			aria-labelledby="interview-title"
		>
			<div className="flex items-baseline justify-between gap-3">
				<h3 id="interview-title">Setup Interview</h3>
				{view.state === "proposed" ? null : (
					<span className="text-sm font-semibold text-mut">
						Round {view.round} of at most 5
					</span>
				)}
			</div>
			{view.state === "thinking" ? <Thinking /> : null}
			{view.state === "asking" ? (
				<QuestionCards key={view.round} view={view} />
			) : null}
			{view.state === "failed" ? <Failed view={view} /> : null}
			{view.state === "proposed" && view.proposal ? (
				<ProposalEditor view={view} profile={profile} />
			) : null}
		</section>
	);
}

function StartInterview({ hasLlm }: { hasLlm: boolean }) {
	const invalidate = useInterviewInvalidate();
	const start = useMutation({
		mutationFn: () => startInterview(),
		onSuccess: invalidate,
	});
	const refused = start.data?.ok === false;
	return (
		<div className="flex flex-col gap-3" data-testid="interview-start">
			<h3>Setup Interview</h3>
			{hasLlm && !refused ? (
				<>
					<p className="text-sm text-mut">
						A few rounds of questions, then a Brief to edit.
					</p>
					<div>
						<Button onClick={() => start.mutate()} disabled={start.isPending}>
							{start.isPending ? "Starting..." : "Start Setup Interview"}
						</Button>
					</div>
					{start.isError ? (
						<p role="alert" className="text-sm text-bad">
							Could not start. Try again.
						</p>
					) : null}
				</>
			) : (
				<p className="text-sm text-mut" data-testid="interview-needs-llm">
					Needs an{" "}
					<Link
						to="/settings/llm"
						className="font-semibold text-a underline-offset-4 hover:underline"
					>
						LLM Key
					</Link>
					.
				</p>
			)}
		</div>
	);
}

function Thinking() {
	return (
		<output
			className="flex items-center gap-3 rounded-lg bg-wash px-4 py-3 text-sm font-semibold text-a"
			data-testid="interview-thinking"
		>
			<span
				aria-hidden="true"
				className="size-2.5 animate-pulse rounded-full bg-a"
			/>
			Thinking. This can take a couple of minutes.
		</output>
	);
}

function AbandonButton({ id }: { id: string }) {
	const invalidate = useInterviewInvalidate();
	const abandon = useMutation({
		mutationFn: () => abandonInterview({ data: { id } }),
		onSuccess: invalidate,
	});
	return (
		<Button
			type="button"
			variant="ghost"
			onClick={() => abandon.mutate()}
			disabled={abandon.isPending}
		>
			Abandon
		</Button>
	);
}

function Failed({ view }: { view: InterviewView }) {
	const invalidate = useInterviewInvalidate();
	const retry = useMutation({
		mutationFn: () => retryRound({ data: { id: view.id } }),
		onSuccess: invalidate,
	});
	return (
		<div className="flex flex-col gap-3" data-testid="interview-failed">
			<p role="alert" className="text-sm text-bad">
				This round failed: {view.error ?? "unknown error"}
			</p>
			<div className="flex gap-2">
				<Button onClick={() => retry.mutate()} disabled={retry.isPending}>
					Retry
				</Button>
				<AbandonButton id={view.id} />
			</div>
		</div>
	);
}

interface Draft {
	choice: number;
	text: string;
}

function recommendedIndex(question: Question): number {
	const at = question.options.findIndex((o) => o.recommended);
	return at === -1 ? 0 : at;
}

function isAnswered(draft: Draft | undefined): boolean {
	if (!draft) return false;
	return draft.choice !== OWN || draft.text.trim() !== "";
}

function QuestionCards({ view }: { view: InterviewView }) {
	const id = useId();
	const invalidate = useInterviewInvalidate();
	const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
		Object.fromEntries(
			view.questions.map((q) => [
				q.id,
				{ choice: recommendedIndex(q), text: "" },
			]),
		),
	);
	const answer = useMutation({
		mutationFn: (answers: Answer[]) =>
			answerRound({ data: { id: view.id, answers } }),
		onSuccess: invalidate,
	});
	const ready = view.questions.every((q) => isAnswered(drafts[q.id]));

	function update(questionId: string, patch: Partial<Draft>) {
		setDrafts((all) => {
			const current = all[questionId] ?? { choice: OWN, text: "" };
			return { ...all, [questionId]: { ...current, ...patch } };
		});
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		if (!ready) return;
		answer.mutate(
			view.questions.map((q) => {
				const draft = drafts[q.id] ?? { choice: OWN, text: "" };
				const text = draft.text.trim();
				return {
					questionId: q.id,
					choice: draft.choice === OWN ? null : draft.choice,
					text: text === "" ? null : text.slice(0, 500),
				};
			}),
		);
	}

	return (
		<form className="flex flex-col gap-4" onSubmit={submit} noValidate>
			{view.questions.map((question, qi) => {
				const draft = drafts[question.id];
				const name = `${id}-q${qi}`;
				return (
					<fieldset
						key={question.id}
						className="flex flex-col gap-3 rounded-lg border border-line bg-paper p-4"
						data-testid="question-card"
					>
						<legend className="sr-only">{question.text}</legend>
						<p aria-hidden="true" className="font-head text-base font-bold">
							{question.text}
						</p>
						<div className="flex flex-col gap-2">
							{question.options.map((option, oi) => (
								<label
									key={option.label}
									className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-[15px] ${
										draft?.choice === oi
											? "border-a bg-wash"
											: "border-line hover:border-a/50"
									}`}
								>
									<input
										type="radio"
										name={name}
										className="accent-a"
										checked={draft?.choice === oi}
										onChange={() => update(question.id, { choice: oi })}
									/>
									<span className="flex-1">{option.label}</span>
									{option.recommended ? (
										<span
											className="rounded-full bg-chip px-2 py-0.5 text-[11px] font-semibold text-a"
											data-testid="recommended"
										>
											Recommended
										</span>
									) : null}
								</label>
							))}
							<label className="flex cursor-pointer items-center gap-3 px-3 py-1 text-sm text-mut">
								<input
									type="radio"
									name={name}
									className="accent-a"
									checked={draft?.choice === OWN}
									onChange={() => update(question.id, { choice: OWN })}
								/>
								Only my own words
							</label>
						</div>
						<input
							className={controlClass}
							aria-label={`Your own words: ${question.text}`}
							placeholder="Your own words (optional)"
							maxLength={500}
							value={draft?.text ?? ""}
							onChange={(e) => update(question.id, { text: e.target.value })}
						/>
					</fieldset>
				);
			})}
			{answer.isError ? (
				<p role="alert" className="text-sm text-bad">
					Could not send the answers. Try again.
				</p>
			) : null}
			<div className="flex gap-2">
				<Button type="submit" size="lg" disabled={!ready || answer.isPending}>
					{answer.isPending ? "Answering..." : "Answer"}
				</Button>
				<AbandonButton id={view.id} />
			</div>
		</form>
	);
}

function locationOptions(chosen: string[]): string[] {
	const named = LOCATION_BUCKETS.map((b) => b.slug as string);
	return [...named, ...chosen.filter((s) => !named.includes(s))];
}

function ProposalEditor({
	view,
	profile,
}: {
	view: InterviewView;
	profile: Profile;
}) {
	const id = useId();
	const queryClient = useQueryClient();
	const proposal = view.proposal ?? { brief: "", profile: {} };
	const proposed = proposal.profile;
	const [brief, setBrief] = useState(proposal.brief);
	const [level, setLevel] = useState<string>(
		proposed.level ?? profile.level ?? "",
	);
	const [floor, setFloor] = useState(
		formatPounds(proposed.floorGbp ?? profile.floorGbp),
	);
	const [locations, setLocations] = useState<string[]>(
		proposed.targetLocations ?? profile.targetLocations,
	);
	const [stack, setStack] = useState(
		(proposed.stack ?? profile.stack).join(", "),
	);
	const [topics, setTopics] = useState<ProbeTopics>(
		proposed.probeTopics ?? profile.probeTopics,
	);
	const [floorStored] = useState(floor !== "");
	const [problem, setProblem] = useState<string | null>(null);
	const save = useMutation({
		mutationFn: (changes: ProfileChanges) =>
			saveInterview({ data: { id: view.id, brief, profile: changes } }),
		// A refused own topic line saved nothing; the tick list shows why.
		onSuccess: (result) =>
			result.ok &&
			Promise.all(
				[
					interviewKeys.all,
					briefKeys.all,
					profileKeys.all,
					meKeys.all,
					jobsKeys.all,
				].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			),
	});

	function submit(event: FormEvent) {
		event.preventDefault();
		if (brief.trim() === "") return setProblem("The Brief is empty.");
		if (brief.length > MAX_BRIEF)
			return setProblem("The Brief is over 2,000 characters.");
		const floorGbp = parsePounds(floor);
		if (floorGbp === "invalid")
			return setProblem("The Floor is not an amount.");
		const chosen = LEVELS.find((l) => l.slug === level)?.slug;
		const probeTopics = probeTopicsInput.safeParse(topics);
		if (!probeTopics.success)
			return setProblem(
				probeTopics.error.issues[0]?.message ?? "Check the Probe Topics.",
			);
		setProblem(null);
		// The lines on screen are the lines sent, so a refused line's number matches.
		setTopics(probeTopics.data);
		save.mutate({
			probeTopics: probeTopics.data,
			...(chosen ? { level: chosen } : {}),
			...(floorGbp === null ? {} : { floorGbp }),
			targetLocations: locations.slice(0, 10),
			stack: stack
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
				.slice(0, 30),
		});
	}

	return (
		<form
			className="flex flex-col gap-5"
			onSubmit={submit}
			noValidate
			data-testid="interview-proposal"
		>
			<p className="text-sm text-mut">Edit, then Save. Nothing is saved yet.</p>
			<div className="flex flex-col gap-1.5">
				<div className="flex items-end justify-between gap-3">
					<label
						htmlFor={`${id}-brief`}
						className="text-[13px] font-semibold text-mut"
					>
						Proposed Brief
					</label>
					<BriefCount text={brief} />
				</div>
				<textarea
					id={`${id}-brief`}
					className={`${controlClass} h-auto min-h-[220px] py-2 leading-relaxed`}
					value={brief}
					onChange={(e) => setBrief(e.target.value)}
				/>
			</div>
			<div className="grid gap-5 desk:grid-cols-2">
				<Field id={`${id}-level`} label="Proposed level">
					<select
						id={`${id}-level`}
						className={controlClass}
						value={level}
						onChange={(e) => setLevel(e.target.value)}
					>
						<option value="">Keep as it is</option>
						{LEVELS.map((l) => (
							<option key={l.slug} value={l.slug}>
								{l.displayName}
							</option>
						))}
					</select>
				</Field>
				<FloorField value={floor} onChange={setFloor} stored={floorStored} />
			</div>
			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1.5 text-[13px] font-semibold text-mut">
					Target locations
				</legend>
				<div className="flex flex-wrap gap-2">
					{locationOptions(locations).map((slug) => {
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
									onChange={(e) =>
										setLocations((list) =>
											e.target.checked
												? [...list, slug]
												: list.filter((item) => item !== slug),
										)
									}
								/>
								{locationName(slug)}
							</label>
						);
					})}
				</div>
			</fieldset>
			<Field id={`${id}-stack`} label="Proposed stack" hint="Comma separated.">
				<input
					id={`${id}-stack`}
					className={controlClass}
					autoComplete="off"
					value={stack}
					onChange={(e) => setStack(e.target.value)}
				/>
			</Field>
			<ProbeTopicsField
				value={topics}
				onChange={setTopics}
				refused={save.data?.ok === false ? save.data.refused : []}
			/>
			{problem ? (
				<p role="alert" className="text-sm font-semibold text-bad">
					{problem}
				</p>
			) : null}
			{save.isError ? (
				<p role="alert" className="text-sm text-bad">
					Could not save. Try again.
				</p>
			) : null}
			<div className="flex gap-2">
				<Button type="submit" size="lg" disabled={save.isPending}>
					{save.isPending ? "Saving..." : "Save"}
				</Button>
				<AbandonButton id={view.id} />
			</div>
		</form>
	);
}
