/**
 * Connect any mailbox by IMAP and SMTP (`mailbox.imap-smtp`): Jobs checks
 * both logins before saving and says which one failed. Hosts on a private
 * or local network are refused before any connection.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input } from "@viktorbarzin/ui";
import { type FormEvent, useState } from "react";
import { FormField } from "#/components/profile/fields";
import { mailboxKeys, meKeys } from "#/lib/query-keys";
import {
	type ConnectImapResult,
	connectImap,
} from "#/server/mail/mailboxes.functions";
import { HistoryRange, type RangeMonths } from "./history-range";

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
		<Card className="gap-0 scroll-mt-6 p-6" data-testid="imap-form">
			<h2 className="font-heading text-lg font-semibold mb-1" id="imap">
				IMAP and SMTP
			</h2>
			<p className="mb-5 max-w-prose text-sm text-muted-foreground">
				Use an app password where your provider offers one.
			</p>
			<form className="flex flex-col gap-5" onSubmit={submit} noValidate>
				<div className="grid gap-4 md:grid-cols-2">
					<FormField id="imap-address" label="Email address">
						<Input
							id="imap-address"
							type="email"
							autoComplete="email"
							value={address}
							onChange={(e) => setAddress(e.target.value)}
							onBlur={fillHosts}
						/>
					</FormField>
					<FormField
						id="imap-username"
						label="Username"
						hint="Empty means the email address."
					>
						<Input
							id="imap-username"
							autoComplete="username"
							placeholder={address || undefined}
							value={username}
							onChange={(e) => setUsername(e.target.value)}
						/>
					</FormField>
					<FormField
						id="imap-password"
						label="Password or app password"
						className="md:col-span-2"
					>
						<Input
							id="imap-password"
							type="password"
							autoComplete="off"
							value={password}
							onChange={(e) => setPassword(e.target.value)}
						/>
					</FormField>
				</div>
				<div className="grid grid-cols-[1fr_6.5rem] gap-4 lg:grid-cols-[1fr_6.5rem_1fr_6.5rem]">
					<FormField id="imap-host" label="IMAP server">
						<Input
							id="imap-host"
							autoComplete="off"
							spellCheck={false}
							placeholder="imap.example.com"
							value={imapHost}
							onChange={(e) => setImapHost(e.target.value)}
						/>
					</FormField>
					<FormField id="imap-port" label="IMAP port">
						<Input
							id="imap-port"
							inputMode="numeric"
							value={imapPort}
							onChange={(e) => setImapPort(e.target.value)}
						/>
					</FormField>
					<FormField id="smtp-host" label="SMTP server">
						<Input
							id="smtp-host"
							autoComplete="off"
							spellCheck={false}
							placeholder="smtp.example.com"
							value={smtpHost}
							onChange={(e) => setSmtpHost(e.target.value)}
						/>
					</FormField>
					<FormField id="smtp-port" label="SMTP port">
						<Input
							id="smtp-port"
							inputMode="numeric"
							value={smtpPort}
							onChange={(e) => setSmtpPort(e.target.value)}
						/>
					</FormField>
				</div>
				<HistoryRange name="imap-range" value={range} onChange={setRange} />
				{refused ? (
					<p
						role="alert"
						className="rounded-lg bg-muted px-4 py-3 text-sm text-destructive"
						data-testid="imap-error"
					>
						Not connected. {refused.message}
					</p>
				) : null}
				{connect.isError ? (
					<p role="alert" className="text-sm text-destructive">
						Not connected. Check every field and try again.
					</p>
				) : null}
				{connect.data?.ok ? (
					<output className="text-sm font-semibold text-primary">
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
