/** The signed-out page and the frame of the pages outside the App shell. */
import { SignInPage } from "@viktorbarzin/ui/patterns";
import type { ReactNode } from "react";

import { app } from "#/app.config";

export function Landing({ signInUrl }: { signInUrl: string }) {
	return (
		<SignInPage
			appName={app.displayName}
			title={app.displayName}
			description="Recruiter replies, Roles and pay data."
			signInHref={signInUrl}
			footer={
				<a className="underline underline-offset-4" href="/privacy">
					Privacy
				</a>
			}
		/>
	);
}

/** Pages outside the shell (privacy, goodbye, pending, onboarding): the app's name over the page. */
export function PlainPage({ children }: { children: ReactNode }) {
	return (
		<div data-app-root="" className="min-h-dvh">
			<header className="flex h-14 items-center border-b px-4">
				<a href="/" className="font-heading text-lg font-semibold">
					{app.displayName}
				</a>
			</header>
			<main className="mx-auto max-w-2xl px-4 py-8">{children}</main>
		</div>
	);
}
