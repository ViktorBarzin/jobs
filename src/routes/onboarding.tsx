import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Card } from "@viktorbarzin/ui";
import { useState } from "react";
import { InterviewOffer } from "#/components/onboarding/interview-offer";
import { Steps } from "#/components/onboarding/steps";
import {
	ProfileForm,
	type ProfileFormValues,
} from "#/components/profile/profile-form";
import { meKeys, profileKeys } from "#/lib/query-keys";
import { getMe } from "#/server/me.functions";
import { getProfile, saveProfile } from "#/server/profile/profile.functions";

/**
 * Onboarding (US2): after the privacy page, the Profile, then the Inbox
 * (`access.open-signup`: no approval step). A User with an LLM back end is
 * offered the Setup Interview at the end (spec 002 `interview.entry`). A
 * User whose Profile has a level is done and goes straight to the Inbox.
 * The root guard sends anyone who has not accepted the privacy page there
 * first.
 */
export const Route = createFileRoute("/onboarding")({
	head: () => ({ meta: [{ title: "Your Profile · Jobs" }] }),
	beforeLoad: async ({ context }) => {
		if (!context.shell.member) throw redirect({ to: "/" });
		const me = await getMe();
		if (me.hasProfile) throw redirect({ to: "/" });
	},
	component: Onboarding,
});

function Onboarding() {
	const router = useRouter();
	const queryClient = useQueryClient();
	const [offer, setOffer] = useState(false);
	const profile = useQuery({
		queryKey: profileKeys.all,
		queryFn: () => getProfile(),
	});
	const save = useMutation({
		mutationFn: (values: ProfileFormValues) =>
			saveProfile({
				data: { ...values, digestEnabled: profile.data?.digestEnabled ?? true },
			}),
		onSuccess: async (result) => {
			// A refused own Probe Topic line saved nothing; the form shows why.
			if (!result.ok) return;
			await queryClient.invalidateQueries({ queryKey: meKeys.all });
			await queryClient.invalidateQueries({ queryKey: profileKeys.all });
			const me = await getMe();
			if (me.llm === "none") await router.navigate({ to: "/" });
			else setOffer(true);
		},
	});

	if (offer)
		return (
			<article className="flex flex-col gap-4">
				<Steps current="Inbox" />
				<h1 className="font-heading text-2xl font-semibold tracking-tight">
					Your Profile is saved
				</h1>
				<Card className="gap-0 p-5 md:p-7">
					<InterviewOffer />
				</Card>
			</article>
		);

	return (
		<article className="flex flex-col gap-4">
			<Steps current="Profile" />
			<h1 className="font-heading text-2xl font-semibold tracking-tight">
				Your Profile
			</h1>
			<Card className="gap-0 p-5 md:p-7">
				{profile.isPending ? (
					<p className="text-muted-foreground">Loading...</p>
				) : profile.isError ? (
					<p role="alert">Could not load your Profile.</p>
				) : (
					<ProfileForm
						initial={profile.data}
						submitLabel="Save and open the Inbox"
						pending={save.isPending}
						requireLevel
						refused={save.data?.ok === false ? save.data.refused : []}
						onSubmit={(values) => save.mutate(values)}
					/>
				)}
				{save.isError ? (
					<p role="alert" className="mt-3 text-sm text-destructive">
						Could not save. Check the form and try again.
					</p>
				) : null}
			</Card>
		</article>
	);
}
