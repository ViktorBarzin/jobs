/**
 * Gmail connect (`mailbox.google-oauth`, `mailbox.gmail-cap`): pick the
 * History Scan range, then one trip through Google's consent screens. When
 * Gmail connect is closed (100 Users, or switched off) the card says so and
 * points to IMAP and SMTP.
 */
import { useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { buttonVariants } from "#/components/ui/button";
import { HistoryRange, type RangeMonths } from "./history-range";

export function GmailConnect({ open }: { open: boolean }) {
	const [range, setRange] = useState<RangeMonths>(3);
	if (!open)
		return (
			<Card className="p-6" data-testid="gmail-closed">
				<h2 className="mb-1">Gmail</h2>
				<p className="max-w-prose">
					One-click Gmail connect is closed: Google lets an unverified app reach
					100 Users, and Jobs has reached them. Gmail still works by IMAP and
					SMTP with an app password.{" "}
					<a
						className="font-semibold text-a underline-offset-4 hover:underline"
						href="#imap"
					>
						Connect by IMAP and SMTP
					</a>
					.
				</p>
			</Card>
		);
	return (
		<Card className="p-6" data-testid="gmail-connect">
			<h2 className="mb-1">Gmail</h2>
			<p className="mb-4 max-w-prose text-sm text-mut">
				Google asks you to let Jobs read and send mail. Jobs is not verified by
				Google, so a warning screen comes first: choose "Advanced", then
				continue. Leave both Gmail boxes ticked.
			</p>
			<div className="flex flex-col gap-4">
				<HistoryRange name="gmail-range" value={range} onChange={setRange} />
				<div>
					<a
						className={buttonVariants({ size: "lg" })}
						href={`/api/mailboxes/google/start?historyMonths=${range}`}
						data-testid="gmail-connect-button"
					>
						Connect Gmail
					</a>
				</div>
			</div>
		</Card>
	);
}
