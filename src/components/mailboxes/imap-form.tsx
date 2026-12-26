/**
 * Connect any mailbox by IMAP and SMTP (`mailbox.imap-smtp`): Jobs checks
 * both logins before saving and says which one failed. Hosts on a private
 * or local network are refused before any connection.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { Button } from "#/components/ui/button";
import { mailboxKeys, meKeys } from "#/lib/query-keys";
import {
	type ConnectImapResult,
	connectImap,
} from "#/server/mail/mailboxes.functions";
import { HistoryRange, type RangeMonths } from "./history-range";

const control =
	"h-10 w-full rounded-lg border border-line bg-paper px-3 text-[15px] text-ink outline-none focus-visible:border-a focus-visible:ring-[3px] focus-visible:ring-a/30";

function Field({
	id,
	label,
	hint,
	className = "",
	children,
}: {
	id: string;
	label: string;
	hint?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
			<label htmlFor={id} className="text-[13px] font-semibold text-mut">
				{label}
			</label>
			{children}
			{hint ? <p className="text-xs text-mut">{hint}</p> : null}
		</div>
	);
}

/** imap.gmail.com and smtp.gmail.com for a Gmail address, else imap.<domain> and smtp.<domain>. */
function guessHosts(address: string): { imap: string; smtp: string } | null {
	const domain = address.split("@")[1]?.trim().toLowerCase();
	if (!domain?.includes(".")) return null;
	if (domain === "gmail.com" || domain === "googlemail.com")
		return { imap: "imap.gmail.com", smtp: "smtp.gmail.com" };
	return { imap: `imap.${domain}`, smtp: `smtp.${domain}` };
}

export function ImapForm() {
	const queryClient = useQueryClient();
	const [address, setAddress] = useState("");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [imapHost, setImapHost] = useState("");
	const [imapPort, setImapPort] = useState("993");
	const [smtpHost, setSmtpHost] = useState("");
	const [smtpPort, setSmtpPort] = useState("587");
	const [range, setRange] = useState<RangeMonths>(3);

	const connect = useMutation({
		mutationFn: (): Promise<ConnectImapResult> =>
			connectImap({
				data: {
					address: address.trim(),
					username: (username || address).trim(),
					password,
					imapHost,
					imapPort: Number(imapPort),
					smtpHost,
					smtpPort: Number(smtpPort),
					historyMonths: range,
				},
			}),
		onSuccess: async (result) => {
			if (!result.ok) return;
			setPassword("");
			await Promise.all(
				[mailboxKeys.all, meKeys.all].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			);
		},
	});

	function fillHosts() {
		const guess = guessHosts(address);
		if (!guess) return;
		if (!imapHost) setImapHost(guess.imap);
		if (!smtpHost) setSmtpHost(guess.smtp);
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		connect.mutate();
	}

	const refused = connect.data && !connect.data.ok ? connect.data : null;
	const missing = !address || !password || !imapHost || !smtpHost;
	return (
		<Card className="scroll-mt-6 p-6" data-testid="imap-form">
			<h2 className="mb-1" id="imap">
				IMAP and SMTP
			</h2>
			<p className="mb-5 max-w-prose text-sm text-mut">
				Any mailbox: Fastmail, iCloud, Outlook, your own server, or Gmail with
				an app password. Use an app password where your provider offers one.
				Jobs checks both logins before saving, and stores the password
				encrypted; it is never shown again.
			</p>
			<form className="flex flex-col gap-5" onSubmit={submit} noValidate>
				<div className="grid gap-4 desk:grid-cols-2">
					<Field id="imap-address" label="Email address">
						<input
							id="imap-address"
							className={control}
							type="email"
							autoComplete="email"
							value={address}
							onChange={(e) => setAddress(e.target.value)}
							onBlur={fillHosts}
						/>
					</Field>
					<Field
						id="imap-username"
						label="Username"
						hint="Usually the email address; leave empty to use it."
					>
						<input
							id="imap-username"
							className={control}
							autoComplete="username"
							placeholder={address || undefined}
							value={username}
							onChange={(e) => setUsername(e.target.value)}
						/>
					</Field>
					<Field
						id="imap-password"
						label="Password or app password"
						className="desk:col-span-2"
					>
						<input
							id="imap-password"
							className={control}
							type="password"
							autoComplete="off"
							value={password}
							onChange={(e) => setPassword(e.target.value)}
						/>
					</Field>
				</div>
				<div className="grid grid-cols-[1fr_6.5rem] gap-4 desk:grid-cols-[1fr_6.5rem_1fr_6.5rem]">
					<Field id="imap-host" label="IMAP server">
						<input
							id="imap-host"
							className={control}
							autoComplete="off"
							spellCheck={false}
							placeholder="imap.example.com"
							value={imapHost}
							onChange={(e) => setImapHost(e.target.value)}
						/>
					</Field>
					<Field id="imap-port" label="IMAP port">
						<input
							id="imap-port"
							className={control}
							inputMode="numeric"
							value={imapPort}
							onChange={(e) => setImapPort(e.target.value)}
						/>
					</Field>
					<Field id="smtp-host" label="SMTP server">
						<input
							id="smtp-host"
							className={control}
							autoComplete="off"
							spellCheck={false}
							placeholder="smtp.example.com"
							value={smtpHost}
							onChange={(e) => setSmtpHost(e.target.value)}
						/>
					</Field>
					<Field id="smtp-port" label="SMTP port">
						<input
							id="smtp-port"
							className={control}
							inputMode="numeric"
							value={smtpPort}
							onChange={(e) => setSmtpPort(e.target.value)}
						/>
					</Field>
				</div>
				<HistoryRange name="imap-range" value={range} onChange={setRange} />
				{refused ? (
					<p
						role="alert"
						className="rounded-lg bg-wash px-4 py-3 text-sm text-bad"
						data-testid="imap-error"
					>
						Not connected. {refused.message}
					</p>
				) : null}
				{connect.isError ? (
					<p role="alert" className="text-sm text-bad">
						Not connected. Check every field and try again.
					</p>
				) : null}
				{connect.data?.ok ? (
					<output className="text-sm font-semibold text-a">
						Connected. Both logins worked.
					</output>
				) : null}
				<div>
					<Button
						type="submit"
						size="lg"
						disabled={connect.isPending || missing}
					>
						{connect.isPending ? "Checking..." : "Check and connect"}
					</Button>
				</div>
			</form>
		</Card>
	);
}
