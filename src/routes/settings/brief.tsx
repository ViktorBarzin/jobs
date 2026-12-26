import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { AutoProbePanel } from "#/components/brief/auto-probe-panel";
import { BriefForm } from "#/components/brief/brief-form";
import { InterviewPanel } from "#/components/brief/interview-cards";
import { Card } from "#/components/shell/app-shell";
import { briefKeys, meKeys, profileKeys } from "#/lib/query-keys";
import { getMe } from "#/server/me.functions";
import { getBrief } from "#/server/profile/brief.functions";
import { getProfile } from "#/server/profile/profile.functions";

/**
 * Settings, Brief (spec 002): the Brief (`brief.edit`), the Setup
 * Interview (`interview.entry`), and Auto Probe with its daily cap
 * (`autoprobe.default-off`, `autoprobe.daily-cap`).
 */
export const Route = createFileRoute("/settings/brief")({
	head: () => ({ meta: [{ title: "Brief · Jobs" }] }),
	component: BriefSettings,
});

function BriefSettings() {
	const brief = useQuery({
		queryKey: briefKeys.all,
		queryFn: () => getBrief(),
	});
	const me = useQuery({ queryKey: meKeys.all, queryFn: () => getMe() });
	const profile = useQuery({
		queryKey: profileKeys.all,
		queryFn: () => getProfile(),
	});

	if (brief.isPending || me.isPending || profile.isPending)
		return <p className="text-mut">Loading...</p>;
	if (brief.isError || me.isError || profile.isError)
		return <p role="alert">Could not load your Brief.</p>;

	return (
		<div className="flex flex-col gap-5">
			<Card className="p-5 desk:p-7" data-testid="brief-card">
				<BriefForm
					saved={brief.data.brief}
					autoProbeOn={brief.data.autoProbe.enabled}
				/>
			</Card>
			<Card className="p-5 desk:p-7" data-testid="interview-card">
				<InterviewPanel
					hasLlm={me.data.llm !== "none"}
					profile={profile.data}
				/>
			</Card>
			<Card className="p-5 desk:p-7">
				<AutoProbePanel
					key={brief.data.autoProbe.dailyCap}
					state={brief.data}
				/>
			</Card>
		</div>
	);
}
