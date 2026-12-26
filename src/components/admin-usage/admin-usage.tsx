/**
 * The Admin's Usage screen (`access.single-admin`): counts across Users,
 * for 7 or 30 days. No User's content, address or name.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { adminKeys } from "#/lib/query-keys";
import { adminUsage } from "#/server/account/admin-usage.functions";

const BACKENDS: Readonly<Record<string, string>> = {
	house: "House model",
	openai_compatible: "OpenAI-compatible",
	anthropic: "Anthropic",
};

function Stat({
	label,
	value,
	note,
}: {
	label: string;
	value: number;
	note?: string;
}) {
	return (
		<Card className="p-4 desk:p-5">
			<small className="block text-mut">{label}</small>
			<b className="mt-1 block font-head text-[27px]">{value}</b>
			{note ? <small className="text-mut">{note}</small> : null}
		</Card>
	);
}

export function AdminUsage() {
	const [days, setDays] = useState<7 | 30>(7);
	const usage = useQuery({
		queryKey: [...adminKeys.all, "usage", days],
		queryFn: () => adminUsage({ data: { days } }),
	});

	return (
		<div className="flex flex-col gap-4" data-testid="admin-home">
			<fieldset className="flex items-center gap-2">
				<legend className="sr-only">Window</legend>
				{([7, 30] as const).map((n) => (
					<button
						key={n}
						type="button"
						aria-pressed={days === n}
						onClick={() => setDays(n)}
						className="rounded-lg border border-line bg-paper px-3.5 py-1.5 text-sm font-semibold aria-pressed:border-transparent aria-pressed:bg-a aria-pressed:text-on"
					>
						{n} days
					</button>
				))}
			</fieldset>
			{usage.isPending ? <p className="text-mut">Loading...</p> : null}
			{usage.isError ? (
				<p role="alert">
					{usage.error instanceof Error
						? usage.error.message
						: "Could not load usage."}
				</p>
			) : null}
			{usage.data ? (
				<>
					<div
						className="grid grid-cols-2 gap-3 desk:grid-cols-4"
						data-testid="admin-usage"
					>
						<Stat label="Users" value={usage.data.users} />
						<Stat
							label="Connected Mailboxes"
							value={usage.data.mailboxes.gmail + usage.data.mailboxes.imap}
							note={`${usage.data.mailboxes.gmail} Gmail, ${usage.data.mailboxes.imap} IMAP`}
						/>
						<Stat
							label="Google accounts granted"
							value={usage.data.googleGrants}
							note="of Google's lifetime cap of 100"
						/>
						<Stat
							label="Drafts waiting"
							value={usage.data.drafts.waiting}
							note={`${usage.data.drafts.sent} sent, ${usage.data.drafts.ignored} ignored, ${usage.data.drafts.failed} failed`}
						/>
					</div>
					<Card className="overflow-hidden">
						<h2 className="px-5 pt-5 pb-3 text-[21px]">
							LLM calls, last {days} days
						</h2>
						{usage.data.llmCalls.length === 0 ? (
							<p className="px-5 pb-5 text-sm text-mut">
								No LLM calls in this window.
							</p>
						) : (
							<table className="w-full text-sm">
								<thead className="text-left text-xs text-mut">
									<tr className="border-b border-line">
										<th className="px-5 py-2 font-normal">Back end</th>
										<th className="px-3 py-2 font-normal">Purpose</th>
										<th className="px-3 py-2 font-normal">Result</th>
										<th className="px-5 py-2 text-right font-normal">Calls</th>
									</tr>
								</thead>
								<tbody>
									{usage.data.llmCalls.map((row) => (
										<tr
											key={`${row.backend}-${row.purpose}-${row.ok}`}
											className="border-b border-line last:border-0"
										>
											<td className="px-5 py-2.5">
												{BACKENDS[row.backend] ?? row.backend}
											</td>
											<td className="px-3 py-2.5">
												{row.purpose.replace("_", " ")}
											</td>
											<td className={`px-3 py-2.5 ${row.ok ? "" : "text-bad"}`}>
												{row.ok ? "ok" : "failed"}
											</td>
											<td className="px-5 py-2.5 text-right font-semibold">
												{row.count}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</Card>
				</>
			) : null}
		</div>
	);
}
