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
		text: "Gmail connected.",
		bad: false,
	},
	denied: {
		text: "Not connected: you stopped at Google's screen.",
		bad: true,
	},
	closed: {
		text: "Gmail connect is closed. Use IMAP and SMTP.",
		bad: true,
	},
	scopes: {
		text: "Connect again with both Gmail boxes ticked.",
		bad: true,
	},
	error: {
		text: "Google did not finish. Try again, or use IMAP and SMTP.",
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
					className={`rounded-xl px-5 py-4 text-sm ${
						outcome.bad
							? "bg-card text-destructive"
							: "bg-secondary text-foreground"
					}`}
					data-testid="gmail-outcome"
					data-outcome={shown}
				>
					{outcome.text}
				</p>
			) : null}
			{me.data && me.data.llm === "none" ? (
				<p className="rounded-xl bg-card px-5 py-4 text-sm">
					Add an LLM Key first; Jobs reads mail only with one.
				</p>
			) : null}
			{boxes.isPending ? (
				<p className="text-muted-foreground">Loading...</p>
			) : boxes.isError ? (
				<p role="alert">Could not load your mailboxes.</p>
			) : (
				<MailboxList boxes={boxes.data} />
			)}
			{me.data ? <GmailConnect state={me.data.gmailConnect} /> : null}
			<ImapForm />
		</div>
	);
}
