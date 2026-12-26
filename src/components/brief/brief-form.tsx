/**
 * The Brief (`brief.edit`): a textarea of up to 2,000 characters with a
 * count, saved on "Save Brief". Saving it empty clears the Brief and
 * switches Auto Probe off (`autoprobe.default-off`).
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import { controlClass } from "#/components/profile/fields";
import { Button } from "#/components/ui/button";
import { MAX_BRIEF } from "#/lib/brief";
import { briefKeys, inboxKeys, profileKeys } from "#/lib/query-keys";
import { saveBrief } from "#/server/profile/brief.functions";

/** "123 / 2,000", red past the limit. */
export function BriefCount({ text }: { text: string }) {
	const over = text.length > MAX_BRIEF;
	return (
		<span
			className={`text-xs tabular-nums ${over ? "font-semibold text-bad" : "text-mut"}`}
			data-testid="brief-count"
		>
			{text.length.toLocaleString("en-GB")} /{" "}
			{MAX_BRIEF.toLocaleString("en-GB")}
		</span>
	);
}

export function BriefForm({
	saved,
	autoProbeOn,
}: {
	saved: string | null;
	autoProbeOn: boolean;
}) {
	const queryClient = useQueryClient();
	const [text, setText] = useState(saved ?? "");
	// A Brief saved elsewhere (another tab, the Setup Interview) replaces an
	// unedited form; edits in progress stay.
	const [base, setBase] = useState(saved);
	if (saved !== base) {
		setBase(saved);
		if (text === (base ?? "")) setText(saved ?? "");
	}
	const save = useMutation({
		mutationFn: (brief: string) => saveBrief({ data: { brief } }),
		onSuccess: () =>
			Promise.all(
				[briefKeys.all, profileKeys.all, inboxKeys.all].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			),
	});
	const over = text.length > MAX_BRIEF;
	const clearing = text.trim() === "" && saved !== null;

	function submit(event: FormEvent) {
		event.preventDefault();
		if (over) return;
		save.mutate(text);
	}

	return (
		<form className="flex flex-col gap-3" onSubmit={submit} noValidate>
			<div className="flex items-end justify-between gap-3">
				<label htmlFor="brief-text" className="font-head text-lg font-bold">
					Brief
				</label>
				<BriefCount text={text} />
			</div>
			<textarea
				id="brief-text"
				className={`${controlClass} h-auto min-h-[220px] py-2 leading-relaxed`}
				placeholder="Staff platform roles. Fit: AI labs. Not a fit: crypto."
				aria-describedby="brief-hint"
				value={text}
				onChange={(e) => {
					setText(e.target.value);
					save.reset();
				}}
			/>
			<p id="brief-hint" className="text-xs text-mut">
				Roles, companies, deal breakers and pay bars. Fit is judged against it.
			</p>
			{clearing && autoProbeOn ? (
				<p
					className="text-sm font-semibold text-bad"
					data-testid="brief-clear-warning"
				>
					Saving it empty switches Auto Probe off.
				</p>
			) : null}
			{save.isError ? (
				<p role="alert" className="text-sm text-bad">
					Could not save. Try again.
				</p>
			) : null}
			<div className="flex items-center gap-3">
				<Button type="submit" size="lg" disabled={save.isPending || over}>
					{save.isPending ? "Saving..." : "Save Brief"}
				</Button>
				{save.isSuccess ? (
					<output
						className="text-sm font-semibold text-a"
						data-testid="brief-saved"
					>
						Saved.
					</output>
				) : null}
			</div>
		</form>
	);
}
