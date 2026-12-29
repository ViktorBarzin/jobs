import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { Button, buttonVariants } from "@viktorbarzin/ui";
import { useState } from "react";
import { PrivacyNotice } from "#/components/onboarding/privacy-notice";
import { Steps } from "#/components/onboarding/steps";
import { meKeys, profileKeys } from "#/lib/query-keys";
import { getMe } from "#/server/me.functions";
import { acceptPrivacy } from "#/server/profile/profile.functions";

/**
 * The privacy page (`access.privacy-page`). Public: Google needs a privacy
 * URL it can open signed out. A member who has not accepted it yet is sent
 * here by the root guard; accepting goes on to the Profile, or to the Inbox
 * when the Profile is filled in already.
 */
export const Route = createFileRoute("/privacy")({
	head: () => ({ meta: [{ title: "Privacy · Jobs" }] }),
	component: PrivacyPage,
});

function PrivacyPage() {
	const { shell } = Route.useRouteContext();
	const router = useRouter();
	const queryClient = useQueryClient();
	const [accepting, setAccepting] = useState(false);
	const [failed, setFailed] = useState(false);
	const signingUp = shell.member && !shell.privacyAccepted;

	async function accept() {
		setAccepting(true);
		setFailed(false);
		try {
			await acceptPrivacy();
			const me = await getMe();
			await queryClient.invalidateQueries({ queryKey: meKeys.all });
			await queryClient.invalidateQueries({ queryKey: profileKeys.all });
			await router.navigate({ to: me.hasProfile ? "/" : "/onboarding" });
		} catch {
			setFailed(true);
			setAccepting(false);
		}
	}

	return (
		<article className="flex flex-col gap-6">
			{signingUp ? <Steps current="Privacy" /> : null}
			<h1 className="font-heading text-2xl font-semibold tracking-tight">
				Privacy
			</h1>
			<PrivacyNotice />
			<div className="flex flex-wrap items-center gap-4 border-t border-border pt-6">
				{signingUp ? (
					<>
						<Button size="lg" onClick={accept} disabled={accepting}>
							{accepting ? "Saving..." : "I have read this, continue"}
						</Button>
						{failed ? (
							<p role="alert" className="text-sm text-destructive">
								Could not save. Try again.
							</p>
						) : null}
					</>
				) : shell.member ? (
					<Link to="/" className={buttonVariants({ size: "lg" })}>
						Back to Jobs
					</Link>
				) : !shell.signedIn ? (
					<a href={shell.signInUrl} className={buttonVariants({ size: "lg" })}>
						Sign in
					</a>
				) : null}
			</div>
		</article>
	);
}
