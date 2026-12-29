/**
 * Gmail connect (`mailbox.google-oauth`, `mailbox.gmail-cap`): pick the
 * History Scan range, then one trip through Google's consent screens. When
 * Gmail connect is closed (100 Users, or switched off) the card says so and
 * points to IMAP and SMTP.
 */

import { buttonVariants, Card } from "@viktorbarzin/ui";
import { useState } from "react";
import { HistoryRange, type RangeMonths } from "./history-range";

export function GmailConnect({ state }: { state: "open" | "full" | "off" }) {
	const [range, setRange] = useState<RangeMonths>(3);
	if (state !== "open")
		return (
			<Card className="gap-0 p-6" data-testid="gmail-closed">
				<h2 className="font-heading text-lg font-semibold mb-1">Gmail</h2>
				<p className="max-w-prose">
					{state === "full"
						? "Gmail connect is full at 100 Users."
						: "Gmail connect is not available yet."}{" "}
					<a
						className="font-semibold text-primary underline-offset-4 hover:underline"
						href="#imap"
					>
						Use IMAP and SMTP
					</a>{" "}
					with an app password.
				</p>
			</Card>
		);
	return (
		<Card className="gap-0 p-6" data-testid="gmail-connect">
			<h2 className="font-heading text-lg font-semibold mb-1">Gmail</h2>
			<p className="mb-4 max-w-prose text-sm text-muted-foreground">
				On Google's warning, choose "Advanced". Leave both boxes ticked.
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
