/**
 * The privacy text (`access.privacy-page`): what Jobs stores, that Comp
 * Points are pooled with nothing that names the User and stay after
 * deletion, that the sign-in account stays, and how a person with an
 * existing sign-in asks to be let in (research R3).
 */
import type { ReactNode } from "react";

/** The Admin's address for access requests (research R3: a mailto on the privacy page). */
export const ADMIN_CONTACT = "me@viktorbarzin.me";

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h2 className="font-heading font-semibold text-[20px] md:text-[22px]">
				{title}
			</h2>
			{children}
		</section>
	);
}

export function PrivacyNotice() {
	const askAccess = `mailto:${ADMIN_CONTACT}?subject=${encodeURIComponent("Please add me to Jobs Users")}`;
	return (
		<div className="flex max-w-prose flex-col gap-6 leading-relaxed">
			<Section title="What Jobs stores">
				<ul className="list-disc space-y-1.5 pl-5">
					<li>
						Your Profile. Only you see your current pay and Floor; no Draft,
						Digest or Market figure states them.
					</li>
					<li>
						Your LLM Key and mailbox passwords or Google tokens, encrypted and
						never shown again.
					</li>
					<li>
						Recruiter Threads and your Drafts. Other mail is read once; only its
						message ID is kept.
					</li>
					<li>A count of your LLM calls, never their content.</li>
				</ul>
			</Section>

			<Section title="Your mail">
				<ul className="list-disc space-y-1.5 pl-5">
					<li>Read only with your LLM Key, on your key.</li>
					<li>
						Nothing is sent without your Approval, unless you turn on Auto
						Probe.
					</li>
					<li>Disconnect deletes the credentials and revokes Google access.</li>
				</ul>
			</Section>

			<Section title="Comp Points are pooled">
				<p>
					Pay a recruiter states becomes a Comp Point, pooled into the Market
					with no name, mailbox or recruiter attached. A Market Bucket shows
					only with 3 or more Comp Points; from recruiter mail, from 2 or more
					Users.
				</p>
			</Section>

			<Section title="Leaving Jobs">
				<p>
					Settings, Account deletes your Recruiter Threads, Drafts, mailboxes,
					LLM Key and Profile, and revokes Google access. Comp Points stay in
					the pool, since nothing in them names you. Your shared viktorbarzin.me
					sign-in stays; to remove it, mail{" "}
					<a
						className="font-semibold text-primary underline-offset-4 hover:underline"
						href={`mailto:${ADMIN_CONTACT}`}
					>
						{ADMIN_CONTACT}
					</a>
					.
				</p>
			</Section>

			<p data-testid="ask-access">
				Existing homelab account refused?{" "}
				<a
					className="font-semibold text-primary underline-offset-4 hover:underline"
					href={askAccess}
				>
					Ask the Admin
				</a>{" "}
				to add you to Jobs Users.
			</p>
		</div>
	);
}
