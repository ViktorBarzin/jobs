/** The signed-out page: what Jobs is, a Sign in link and the privacy page. */
import type { ReactNode } from "react";

import { app } from "#/app.config";
import { Button } from "#/components/ui/button";
import { WaveMark } from "./icons";

export function Landing({ signInUrl }: { signInUrl: string }) {
	return (
		<main className="grid min-h-dvh desk:grid-cols-[minmax(280px,38%)_1fr]">
			<section className="relative flex flex-col justify-end gap-4 overflow-hidden bg-rail px-6 py-10 text-rail-ink desk:px-12 desk:py-16">
				<WaveMark size={48} />
				<h1 className="text-[40px] desk:text-[56px]">{app.displayName}</h1>
				<p className="max-w-sm text-rail-mut">
					Recruiter replies you approve, Roles from the boards, and pay data
					pooled from everyone who uses it.
				</p>
			</section>
			<section className="flex flex-col justify-center gap-5 px-6 py-10 desk:px-16">
				<h2>Sign in to continue</h2>
				<p className="max-w-prose text-mut">
					Jobs drafts a reply to each recruiter who writes to you and sends
					nothing until you approve it.
				</p>
				<div className="flex flex-wrap items-center gap-4">
					<Button asChild size="lg">
						<a href={signInUrl}>Sign in</a>
					</Button>
					<a
						className="font-semibold text-a underline-offset-4 hover:underline"
						href="/privacy"
					>
						Privacy
					</a>
				</div>
			</section>
		</main>
	);
}

/** Pages outside the shell (privacy, goodbye, pending, onboarding): a slim navy top bar. */
export function PlainPage({ children }: { children: ReactNode }) {
	return (
		<div className="min-h-dvh">
			<header className="flex h-16 items-center gap-2 bg-rail px-4 font-head text-[23px] font-bold text-rail-ink">
				<WaveMark size={26} />
				<a href="/">{app.displayName}</a>
			</header>
			<main className="mx-auto max-w-2xl px-4 py-8">{children}</main>
		</div>
	);
}
