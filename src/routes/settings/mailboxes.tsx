import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { app } from "#/app.config";
import { GmailConnect } from "#/components/mailboxes/gmail-connect";
import { ImapForm } from "#/components/mailboxes/imap-form";
import { MailboxList } from "#/components/mailboxes/mailbox-list";
import { mailboxKeys, meKeys } from "#/lib/query-keys";
import { listMailboxes } from "#/server/mail/mailboxes.functions";
import { getMe } from "#/server/me.functions";

const OUTCOMES = ["connected", "denied", "closed", "scopes", "error"] as const;
type Outcome = (typeof OUTCOMES)[number];

const MESSAGES: Record<Outcome, { text: string; bad: boolean }> = {
	connected: {
		text: "Gmail is connected. Jobs reads it every 5 minutes, and the History Scan starts shortly unless you skipped it.",
		bad: false,
	},
	denied: {
		text: "You stopped at Google's screen, so nothing was connected.",
		bad: true,
	},
	closed: {
		text: "Gmail connect is closed. Connect Gmail by IMAP and SMTP with an app password instead.",
		bad: true,
	},
	scopes: {
		text: "Jobs needs both Gmail boxes ticked: read, to find recruiter mail, and send, for the replies you approve. Google's access is revoked again; connect once more and leave both ticked.",
		bad: true,
	},
	error: {
		text: "Google did not finish the connect. Try again, or use IMAP and SMTP below.",
		bad: true,
	},
};

/**
 * Settings, Mailboxes (mailbox.*, history.*): the Connected Mailboxes, Gmail
 * connect (closed at 100 Users, pointing to IMAP), and the IMAP and SMTP
 * form. `?gmail=` carries the outcome of a Google connect.
 */
export const Route = createFileRoute("/settings/mailboxes")({
	validateSearch: (search: Record<string, unknown>): { gmail?: Outcome } => {
		const gmail = search.gmail;
		return typeof gmail === "string" &&
			(OUTCOMES as readonly string[]).includes(gmail)
			? { gmail: gmail as Outcome }
			: {};
	},
	component: Mailboxes,
});

function Mailboxes() {
	const { shell } = Route.useRouteContext();
	const { gmail } = Route.useSearch();
	const navigate = Route.useNavigate();
	// The outcome shows once; the address loses `?gmail=`, so a reload or the
	// Mailboxes tab does not show it again.
	const [shown] = useState(gmail);
	useEffect(() => {
		if (gmail) void navigate({ search: {}, replace: true });
	}, [gmail, navigate]);
	const poll = shell.realtime ? false : app.pollMs;
	const me = useQuery({
		queryKey: meKeys.all,
		queryFn: () => getMe(),
		refetchInterval: poll,
	});
	const boxes = useQuery({
		queryKey: mailboxKeys.all,
		queryFn: () => listMailboxes(),
		refetchInterval: poll,
	});
	const outcome = shown ? MESSAGES[shown] : null;
	return (
		<div className="flex flex-col gap-5">
			{outcome ? (
				<p
					role={outcome.bad ? "alert" : "status"}
					className={`rounded-card px-5 py-4 text-sm ${
						outcome.bad ? "bg-paper text-bad" : "bg-chip text-ink"
					}`}
					data-testid="gmail-outcome"
					data-outcome={shown}
				>
					{outcome.text}
				</p>
			) : null}
			{me.data && me.data.llm === "none" ? (
				<p className="rounded-card bg-paper px-5 py-4 text-sm">
					Jobs reads a Connected Mailbox only once you add an LLM Key, so the
					calls run on your own account.
				</p>
			) : null}
			{boxes.isPending ? (
				<p className="text-mut">Loading...</p>
			) : boxes.isError ? (
				<p role="alert">Could not load your mailboxes.</p>
			) : (
				<MailboxList boxes={boxes.data} />
			)}
			{me.data ? <GmailConnect open={me.data.gmailConnectOpen} /> : null}
			<ImapForm />
		</div>
	);
}
