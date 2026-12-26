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
			className="mt-6 rounded-card bg-paper p-5 shadow-[0_6px_24px_#0f467309]"
			aria-labelledby={`${id}-title`}
		>
			<h2 id={`${id}-title`} className="text-[18px] desk:text-[21px]">
				Add a company
			</h2>
			<p className="mt-1 text-[13px] text-mut">
				Paste a company's job board address. Every User sees its Roles.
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
					className="h-11 min-w-0 flex-1 basis-64 rounded-card border border-line bg-paper px-3 text-[15px]"
				/>
				<button
					type="submit"
					disabled={add.isPending || !boardUrl.trim()}
					className="h-11 rounded-card bg-a px-5 font-semibold text-on hover:brightness-110 disabled:opacity-45"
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
			<p role="alert" className="mt-3 text-bad">
				Could not add the company. Try again.
			</p>
		);
	if (!result) return null;
	if (result.ok)
		return (
			<output className="block mt-3 text-a" data-testid="add-company-done">
				Added {result.company.displayName}. Its Roles appear after the next
				daily collection.
			</output>
		);
	if (result.reason === "exists")
		return (
			<output className="block mt-3 text-mut" data-testid="add-company-exists">
				{result.company} is already on the list.
			</output>
		);
	return (
		<div role="alert" className="mt-3" data-testid="add-company-refused">
			<p className="text-bad">
				Jobs cannot read that address. It reads these boards:
			</p>
			<ul className="mt-1 list-inside list-disc text-[14px] text-mut">
				{result.supported.map((board) => (
					<li key={board}>{board}</li>
				))}
			</ul>
		</div>
	);
}
