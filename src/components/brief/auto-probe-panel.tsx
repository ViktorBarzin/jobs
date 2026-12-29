/**
 * Auto Probe (`autoprobe.default-off`, `autoprobe.daily-cap`,
 * `autoprobe.time-zone`, `autoprobe.model-text`): the switch, which says it
 * sends model-written Probe Replies and is disabled without a Brief, the
 * daily cap and today's count, and the time zone the send window follows.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button, Input } from "@viktorbarzin/ui";
import { useState } from "react";
import { type BriefState, MAX_DAILY_CAP, MIN_DAILY_CAP } from "#/lib/brief";
import { briefKeys, inboxKeys, profileKeys } from "#/lib/query-keys";
import { setAutoProbe } from "#/server/profile/brief.functions";

function validCap(raw: string): number | null {
	const n = Number(raw);
	return Number.isInteger(n) && n >= MIN_DAILY_CAP && n <= MAX_DAILY_CAP
		? n
		: null;
}

export function AutoProbePanel({ state }: { state: BriefState }) {
	const queryClient = useQueryClient();
	const { enabled, dailyCap } = state.autoProbe;
	const [cap, setCap] = useState(String(dailyCap));
	const save = useMutation({
		mutationFn: (next: { enabled: boolean; dailyCap: number }) =>
			setAutoProbe({ data: next }),
		onSettled: () =>
			Promise.all(
				[briefKeys.all, profileKeys.all, inboxKeys.all].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			),
	});
	const hasBrief = state.brief !== null;
	const on = save.isPending ? save.variables.enabled : enabled;
	const capValue = validCap(cap);
	const refused = save.data?.ok === false;

	return (
		<div className="flex flex-col gap-4" data-testid="auto-probe">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h3
						id="auto-probe-label"
						className="font-heading text-base font-semibold"
					>
						Auto Probe
					</h3>
					<p
						className="mt-1 text-sm text-muted-foreground"
						id="auto-probe-hint"
					>
						{hasBrief
							? "Sends model-written Probe Replies to Fit and Maybe threads after 1 hour. One that falls back to your template waits for you. Cancel from the Inbox."
							: "Sends model-written Probe Replies. Needs a Brief."}
					</p>
					{save.isError || refused ? (
						<p role="alert" className="mt-1 text-sm text-destructive">
							{refused ? "Save a Brief first." : "Could not save. Try again."}
						</p>
					) : null}
				</div>
				<button
					type="button"
					role="switch"
					aria-checked={on}
					aria-labelledby="auto-probe-label"
					aria-describedby="auto-probe-hint"
					disabled={!hasBrief || save.isPending || capValue === null}
					onClick={() =>
						capValue !== null &&
						save.mutate({ enabled: !on, dailyCap: capValue })
					}
					className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
						on ? "bg-primary" : "bg-border"
					}`}
				>
					<span
						className={`absolute top-1 left-1 size-5 rounded-full bg-card shadow transition-transform ${
							on ? "translate-x-5" : ""
						}`}
					/>
				</button>
			</div>

			<div className="grid gap-4 md:grid-cols-[minmax(0,12rem)_1fr] md:items-end">
				<div className="flex flex-col gap-1.5">
					<label
						htmlFor="auto-probe-cap"
						className="text-[13px] font-semibold text-muted-foreground"
					>
						Daily cap
					</label>
					<div className="flex gap-2">
						<Input
							id="auto-probe-cap"
							type="number"
							inputMode="numeric"
							min={MIN_DAILY_CAP}
							max={MAX_DAILY_CAP}
							value={cap}
							aria-invalid={capValue === null}
							onChange={(e) => setCap(e.target.value)}
						/>
						<Button
							type="button"
							variant="outline"
							disabled={
								capValue === null || capValue === dailyCap || save.isPending
							}
							onClick={() =>
								capValue !== null &&
								save.mutate({ enabled: on, dailyCap: capValue })
							}
						>
							Save cap
						</Button>
					</div>
					{capValue === null ? (
						<p role="alert" className="text-xs text-destructive">
							1 to 50.
						</p>
					) : null}
				</div>
				<dl className="grid grid-cols-2 gap-3 text-sm">
					<div>
						<dt className="text-[13px] font-semibold text-muted-foreground">
							Today
						</dt>
						<dd data-testid="auto-probe-today">
							{state.sentToday} of {dailyCap}
						</dd>
					</div>
					<div>
						<dt className="text-[13px] font-semibold text-muted-foreground">
							Time zone
						</dt>
						<dd>
							<Link
								to="/settings/profile"
								className="font-semibold text-primary underline-offset-4 hover:underline"
								data-testid="auto-probe-tz"
							>
								{state.timeZone}
							</Link>
						</dd>
					</div>
				</dl>
			</div>
		</div>
	);
}
