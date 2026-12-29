/**
 * Make an API Key (`apikey.create`, `apikey.shown-once`): a name, Full or
 * Read only, 90 days (default) or Never. The key shows here once, with
 * Copy; Done clears it from the page for good.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input } from "@viktorbarzin/ui";
import { type FormEvent, type ReactNode, useState } from "react";
import { FormField } from "#/components/profile/fields";
import {
	API_KEY_EXPIRIES,
	API_KEY_KINDS,
	type ApiKeyExpiry,
	type ApiKeyKind,
	type CreateApiKeyResult,
	MAX_API_KEYS,
} from "#/lib/api-keys";
import { apiKeyKeys } from "#/lib/query-keys";
import { createApiKey } from "#/server/agent/api-keys.functions";

export const KIND_NAMES: Record<ApiKeyKind, string> = {
	full: "Full",
	read: "Read only",
};

const EXPIRY_NAMES: Record<ApiKeyExpiry, string> = {
	"90d": "90 days",
	never: "Never",
};

function Choice<T extends string>({
	name,
	legend,
	options,
	labels,
	value,
	onChange,
	hint,
}: {
	name: string;
	legend: string;
	options: readonly T[];
	labels: Record<T, string>;
	value: T;
	onChange: (value: T) => void;
	hint?: ReactNode;
}) {
	return (
		<fieldset className="flex flex-col gap-1.5">
			<legend className="mb-1.5 text-[13px] font-semibold text-muted-foreground">
				{legend}
			</legend>
			<div className="flex flex-wrap gap-2">
				{options.map((option) => (
					<label
						key={option}
						className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold ${
							value === option
								? "border-primary bg-muted text-primary"
								: "border-border bg-card"
						}`}
					>
						<input
							type="radio"
							name={name}
							className="accent-primary"
							checked={value === option}
							onChange={() => onChange(option)}
						/>
						{labels[option]}
					</label>
				))}
			</div>
			{hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
		</fieldset>
	);
}

/** The new key, once: a read-only field to select, and Copy. */
function ShownOnce({ secret, onDone }: { secret: string; onDone: () => void }) {
	const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
	async function copy() {
		try {
			await navigator.clipboard.writeText(secret);
			setCopied("yes");
		} catch {
			setCopied("failed");
		}
	}
	return (
		<Card className="gap-0 p-6" data-testid="api-key-shown">
			<h2 className="font-heading text-lg font-semibold mb-1">
				Your new API Key
			</h2>
			<p className="mb-4 text-sm text-muted-foreground">
				Copy it now. It will not show again.
			</p>
			<div className="flex flex-col gap-2 md:flex-row">
				<label htmlFor="api-key-secret" className="sr-only">
					API Key
				</label>
				<Input
					id="api-key-secret"
					className="font-mono text-sm"
					readOnly
					value={secret}
					onFocus={(e) => e.currentTarget.select()}
					data-testid="api-key-secret"
				/>
				<Button type="button" onClick={copy}>
					{copied === "yes" ? "Copied" : "Copy"}
				</Button>
				<Button type="button" variant="outline" onClick={onDone}>
					Done
				</Button>
			</div>
			{copied === "failed" ? (
				<p role="alert" className="mt-2 text-xs text-destructive">
					Could not copy. Select the key and copy it.
				</p>
			) : null}
		</Card>
	);
}

export function NewKeyDialog() {
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [kind, setKind] = useState<ApiKeyKind>("read");
	const [expiry, setExpiry] = useState<ApiKeyExpiry>("90d");
	const [secret, setSecret] = useState<string | null>(null);
	const make = useMutation({
		mutationFn: (): Promise<CreateApiKeyResult> =>
			createApiKey({ data: { name, kind, expiry } }),
		onSuccess: async (result) => {
			if (!result.ok) return;
			setSecret(result.key);
			setName("");
			await queryClient.invalidateQueries({ queryKey: apiKeyKeys.all });
		},
	});

	function submit(event: FormEvent) {
		event.preventDefault();
		if (name.trim() && !make.isPending) make.mutate();
	}

	if (secret !== null)
		return (
			<ShownOnce
				secret={secret}
				onDone={() => {
					setSecret(null);
					make.reset();
				}}
			/>
		);

	const refused = make.data && !make.data.ok;
	return (
		<Card className="gap-0 p-6" data-testid="api-key-new">
			<h2 className="font-heading text-lg font-semibold mb-5">New API Key</h2>
			<form className="flex flex-col gap-5" onSubmit={submit} noValidate>
				<FormField id="api-key-name" label="Name">
					<Input
						id="api-key-name"
						autoComplete="off"
						maxLength={100}
						placeholder="Claude on my laptop"
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</FormField>
				<Choice
					name="api-key-kind"
					legend="Kind"
					options={API_KEY_KINDS}
					labels={KIND_NAMES}
					value={kind}
					onChange={setKind}
					hint={
						kind === "full"
							? "Full can send mail and delete your account."
							: undefined
					}
				/>
				<Choice
					name="api-key-expiry"
					legend="Expires"
					options={API_KEY_EXPIRIES}
					labels={EXPIRY_NAMES}
					value={expiry}
					onChange={setExpiry}
				/>
				{refused ? (
					<p role="alert" className="text-sm text-destructive">
						You have {MAX_API_KEYS} keys. Revoke one first.
					</p>
				) : null}
				{make.isError ? (
					<p role="alert" className="text-sm text-destructive">
						Not made. Try again.
					</p>
				) : null}
				<div>
					<Button
						type="submit"
						size="lg"
						disabled={!name.trim() || make.isPending}
					>
						{make.isPending ? "Making..." : "Make key"}
					</Button>
				</div>
			</form>
		</Card>
	);
}
