/**
 * Add company (`jobs.add-company`): a job board address joins the shared
 * collection list. Its Roles come with the next daily collection; an
 * address Jobs cannot read is refused with the boards it can.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";

import { jobsKeys } from "#/lib/query-keys";
import {
	type AddCompanyResult,
	addCompany,
} from "#/server/roles/roles.functions";

export function AddCompany() {
	const id = useId();
	const queryClient = useQueryClient();
	const [boardUrl, setBoardUrl] = useState("");
	const add = useMutation({
		mutationFn: (url: string) => addCompany({ data: { boardUrl: url } }),
		onSuccess: (result) => {
			if (result.ok) setBoardUrl("");
			void queryClient.invalidateQueries({ queryKey: jobsKeys.all });
		},
	});
	const submit = (e: FormEvent) => {
		e.preventDefault();
		if (boardUrl.trim()) add.mutate(boardUrl.trim());
	};
	return (
		<section
			className="mt-6 rounded-xl bg-card p-5 ring-1 ring-foreground/10"
			aria-labelledby={`${id}-title`}
		>
			<h2
				id={`${id}-title`}
				className="font-heading font-semibold text-[18px] md:text-[21px]"
			>
				Add a company
			</h2>
			<p className="mt-1 text-[13px] text-muted-foreground">
				Paste its job board address.
			</p>
			<form className="mt-3 flex flex-wrap gap-2.5" onSubmit={submit}>
				<label className="sr-only" htmlFor={`${id}-url`}>
					Job board address
				</label>
				<input
					id={`${id}-url`}
					type="text"
					inputMode="url"
					autoComplete="off"
					placeholder="https://boards.greenhouse.io/examplecorp"
					value={boardUrl}
					onChange={(e) => setBoardUrl(e.target.value)}
					className="h-11 min-w-0 flex-1 basis-64 rounded-xl border border-border bg-card px-3 text-[15px]"
				/>
				<button
					type="submit"
					disabled={add.isPending || !boardUrl.trim()}
					className="h-11 rounded-xl bg-primary px-5 font-semibold text-primary-foreground hover:brightness-110 disabled:opacity-45"
				>
					Add company
				</button>
			</form>
			<AddResult result={add.data ?? null} failed={add.isError} />
		</section>
	);
}

function AddResult({
	result,
	failed,
}: {
	result: AddCompanyResult | null;
	failed: boolean;
}) {
	if (failed)
		return (
			<p role="alert" className="mt-3 text-destructive">
				Could not add the company. Try again.
			</p>
		);
	if (!result) return null;
	if (result.ok)
		return (
			<output
				className="block mt-3 text-primary"
				data-testid="add-company-done"
			>
				Added {result.company.displayName}. Roles appear after the next daily
				run.
			</output>
		);
	if (result.reason === "exists")
		return (
			<output
				className="block mt-3 text-muted-foreground"
				data-testid="add-company-exists"
			>
				{result.company} is already on the list.
			</output>
		);
	return (
		<div role="alert" className="mt-3" data-testid="add-company-refused">
			<p className="text-destructive">
				Jobs cannot read that address. It reads these boards:
			</p>
			<ul className="mt-1 list-inside list-disc text-[14px] text-muted-foreground">
				{result.supported.map((board) => (
					<li key={board}>{board}</li>
				))}
			</ul>
		</div>
	);
}
