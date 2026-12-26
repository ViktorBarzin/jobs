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
			<h2 className="text-[20px] desk:text-[22px]">{title}</h2>
			{children}
		</section>
	);
}

export function PrivacyNotice() {
	const askAccess = `mailto:${ADMIN_CONTACT}?subject=${encodeURIComponent("Please add me to Jobs Users")}`;
	return (
		<div className="flex max-w-prose flex-col gap-6 leading-relaxed">
			<p>
				Jobs reads recruiter mail, drafts replies you approve, and pools pay
				figures into the Market. This page says what it keeps and who sees it.
			</p>

			<Section title="What Jobs stores">
				<ul className="list-disc space-y-1.5 pl-5">
					<li>
						Your Profile: level, current pay, Floor, target locations, stack and
						Probe Reply template. Only you see your current pay and your Floor.
						No Draft, Digest or Market figure states them.
					</li>
					<li>
						Your LLM Key and the passwords or Google tokens of your Connected
						Mailboxes, encrypted. They are never shown again after you save
						them.
					</li>
					<li>
						Recruiter Threads in full: the recruiter's messages, the details
						Jobs reads from them, and your Drafts. Every other mail is read once
						to decide whether a recruiter sent it; Jobs keeps only its message
						ID, never its subject or text.
					</li>
					<li>
						A count of your LLM calls for the Admin: purpose, model, time and
						whether it worked. Never what was in them.
					</li>
				</ul>
			</Section>

			<Section title="How your mail is handled">
				<ul className="list-disc space-y-1.5 pl-5">
					<li>
						Jobs reads mail only when you have an LLM Key, and runs the calls on
						your key. The model gets no tools, files or network access.
					</li>
					<li>Nothing is sent from your mailbox without your Approval.</li>
					<li>
						You can disconnect a mailbox at any time. Its credentials are
						deleted and Google access is revoked.
					</li>
				</ul>
			</Section>

			<Section title="Comp Points are pooled">
				<p>
					When a recruiter states pay, Jobs records a Comp Point: company,
					level, location, and base, bonus and equity. Comp Points from every
					User are pooled into the Market with no name, mailbox or recruiter
					attached. A Market Bucket shows only with 3 or more Comp Points, and
					those from recruiter mail must come from 2 or more Users.
				</p>
			</Section>

			<Section title="Leaving Jobs">
				<p>
					Settings, Account deletes your Recruiter Threads, Drafts, Connected
					Mailboxes with their credentials, LLM Key and Profile, and revokes
					Google access. Comp Points stay in the pool after you leave, since
					nothing in them names you.
				</p>
				<p>
					Your sign-in account stays too: it is the shared viktorbarzin.me
					account (Authentik) that other apps use. To have it removed, mail{" "}
					<a
						className="font-semibold text-a underline-offset-4 hover:underline"
						href={`mailto:${ADMIN_CONTACT}`}
					>
						{ADMIN_CONTACT}
					</a>
					.
				</p>
			</Section>

			<Section title="Cannot get in?">
				<p data-testid="ask-access">
					If you already have a viktorbarzin.me sign-in from another app, the
					sign-in page may say you have no access to Jobs. Sign-up adds only new
					accounts to the Jobs Users group, so{" "}
					<a
						className="font-semibold text-a underline-offset-4 hover:underline"
						href={askAccess}
					>
						mail the Admin
					</a>{" "}
					and ask to be added to Jobs Users.
				</p>
			</Section>
		</div>
	);
}
