import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@viktorbarzin/ui";
import { DigestToggle } from "#/components/profile/digest-toggle";
import {
	ProfileForm,
	type ProfileFormValues,
} from "#/components/profile/profile-form";
import { TEMPLATE_GAPS } from "#/lib/probe-template";
import { briefKeys, jobsKeys, meKeys, profileKeys } from "#/lib/query-keys";
import { getProfile, saveProfile } from "#/server/profile/profile.functions";

/**
 * Settings, Profile (`profile.fields`, `profile.floor-private`,
 * `draft.probe-template`, `profile.probe-topics`, `digest.opt-out`). The Floor is shown only here,
 * to its User, marked private and hidden until "Show my Floor".
 */
export const Route = createFileRoute("/settings/profile")({
	component: ProfileSettings,
});

function ProfileSettings() {
	const queryClient = useQueryClient();
	const profile = useQuery({
		queryKey: profileKeys.all,
		queryFn: () => getProfile(),
	});
	const save = useMutation({
		mutationFn: (values: ProfileFormValues) =>
			saveProfile({
				data: { ...values, digestEnabled: profile.data?.digestEnabled ?? true },
			}),
		onSuccess: () =>
			Promise.all(
				[profileKeys.all, meKeys.all, jobsKeys.all, briefKeys.all].map(
					(queryKey) => queryClient.invalidateQueries({ queryKey }),
				),
			),
	});

	if (profile.isPending)
		return <p className="text-muted-foreground">Loading...</p>;
	if (profile.isError) return <p role="alert">Could not load your Profile.</p>;

	const saved = save.data?.ok === true ? save.data : null;
	const refused = save.data?.ok === false ? save.data.refused : [];
	const missing = saved?.missingTopics ?? [];
	return (
		<div className="flex flex-col gap-5">
			<Card className="gap-0 p-5 md:p-7">
				<h2 className="font-heading text-lg font-semibold mb-5">Profile</h2>
				<ProfileForm
					initial={profile.data}
					submitLabel="Save Profile"
					pending={save.isPending}
					requireLevel={false}
					refused={refused}
					onSubmit={(values) => save.mutate(values)}
				/>
				{saved ? (
					<output
						className="mt-3 block text-sm font-semibold text-primary"
						data-testid="profile-saved"
					>
						Saved.
						{missing.length > 0
							? ` Your Probe Reply template does not ask about ${TEMPLATE_GAPS.filter(
									(t) => missing.includes(t.id),
								)
									.map((t) => t.label)
									.join("; ")}.`
							: ""}
					</output>
				) : null}
				{refused.length > 0 ? (
					<p
						role="alert"
						className="mt-3 text-sm font-semibold text-destructive"
						data-testid="profile-refused"
					>
						Not saved. Take the numbers out of your own topics.
					</p>
				) : null}
				{save.isError ? (
					<p role="alert" className="mt-3 text-sm text-destructive">
						Could not save. Check the form and try again.
					</p>
				) : null}
			</Card>
			<Card className="gap-0 p-5 md:p-7" data-testid="digest-card">
				<DigestToggle enabled={profile.data.digestEnabled} />
			</Card>
		</div>
	);
}
