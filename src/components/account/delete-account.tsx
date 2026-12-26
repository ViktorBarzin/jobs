/**
 * Settings, Account (`account.delete`): what deleting removes and what it
 * keeps, and a Delete button that holds until the User types the phrase.
 */
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	DELETE_CONFIRMATION,
	deleteAccount,
} from "#/server/account/account.functions";

export function DeleteAccount() {
	const [typed, setTyped] = useState("");
	const inputId = useId();
	const run = useServerFn(deleteAccount);
	const remove = useMutation({
		mutationFn: () => run({ data: { confirm: DELETE_CONFIRMATION } }),
	});
	const ready = typed.trim().toLowerCase() === DELETE_CONFIRMATION;

	return (
		<Card className="p-5 desk:p-7" data-testid="account-delete">
			<h2 className="mb-2">Delete my account</h2>
			<p className="mb-3 max-w-prose text-sm">
				This deletes, at once and for good:
			</p>
			<ul className="mb-4 list-disc space-y-1 pl-5 text-sm">
				<li>your Recruiter Threads and their Drafts</li>
				<li>
					your Connected Mailboxes with their passwords and tokens; Jobs also
					asks Google to revoke its access to your Gmail
				</li>
				<li>your LLM Key, your Profile and your Floor</li>
				<li>your Company Research reports and your Digest history</li>
			</ul>
			<p className="mb-5 max-w-prose text-sm text-mut">
				The Comp Points your mail added stay in the Market with no link to you,
				so the pooled figures other Users see do not change. Your homelab
				sign-in account is shared with other apps and stays.
			</p>
			<form
				className="flex max-w-md flex-col gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					if (ready && !remove.isPending) remove.mutate();
				}}
			>
				<label htmlFor={inputId} className="text-sm">
					Type <b className="font-body">{DELETE_CONFIRMATION}</b> to confirm
				</label>
				<Input
					id={inputId}
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
					autoComplete="off"
					spellCheck={false}
					data-testid="account-delete-confirm"
				/>
				<Button
					type="submit"
					variant="destructive"
					disabled={!ready || remove.isPending}
					className="self-start"
					data-testid="account-delete-submit"
				>
					{remove.isPending ? "Deleting..." : "Delete my account"}
				</Button>
				{remove.isError ? (
					<p role="alert" className="text-sm text-bad">
						Could not delete your account. Nothing was sent anywhere; try again.
					</p>
				) : null}
			</form>
		</Card>
	);
}
