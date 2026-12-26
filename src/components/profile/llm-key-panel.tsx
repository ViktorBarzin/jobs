/**
 * Settings, LLM Key (`llm.user-key`, `llm.admin-house-model`): the Admin
 * sees "House model"; anyone else sees their key's provider and model (never
 * the key), its last error, and a form that checks a new key with one call
 * before saving it. A refused key shows the provider's own message.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import { Card } from "#/components/shell/app-shell";
import { Button } from "#/components/ui/button";
import { inboxKeys, llmKeyKeys, meKeys } from "#/lib/query-keys";
import {
	deleteLlmKey,
	getLlmKey,
	type LlmKeySummary,
	type SaveLlmKeyResult,
	saveLlmKey,
} from "#/server/profile/llm-key.functions";
import type { LlmKeyInput } from "#/server/profile/schemas";
import { controlClass, Field } from "./fields";

type Kind = LlmKeyInput["kind"];

const KIND_NAMES: Record<Kind, string> = {
	openai_compatible: "OpenAI-compatible",
	anthropic: "Anthropic",
};

export function HouseModel() {
	return (
		<Card className="p-6" data-testid="house-model">
			<h2 className="mb-2">House model</h2>
			<p className="max-w-prose text-mut">
				You are the Admin, so your calls go to the house model on the homelab,
				with no tools, one at a time. You need no LLM Key.
			</p>
		</Card>
	);
}

function CurrentKey({ summary }: { summary: LlmKeySummary }) {
	const queryClient = useQueryClient();
	const remove = useMutation({
		mutationFn: () => deleteLlmKey(),
		onSuccess: () =>
			Promise.all(
				[llmKeyKeys.all, meKeys.all, inboxKeys.all].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			),
	});
	return (
		<Card className="p-6" data-testid="llm-key-current">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="mb-1">Your LLM Key</h2>
					<p>
						<b className="font-head">{KIND_NAMES[summary.kind]}</b> ·{" "}
						<span data-testid="llm-key-model">{summary.model}</span>
					</p>
					{summary.baseUrl ? (
						<p className="text-sm text-mut">{summary.baseUrl}</p>
					) : null}
					<p className="mt-1 text-xs text-mut">
						Checked{" "}
						{new Date(summary.checkedAt).toLocaleString("en-GB", {
							dateStyle: "medium",
							timeStyle: "short",
						})}
						. The key itself is stored encrypted and never shown again.
					</p>
				</div>
				<Button
					variant="outline"
					onClick={() => remove.mutate()}
					disabled={remove.isPending}
				>
					{remove.isPending ? "Deleting..." : "Delete key"}
				</Button>
			</div>
			{summary.lastError ? (
				<p
					role="alert"
					className="mt-4 rounded-lg bg-wash px-4 py-3 text-sm text-bad"
					data-testid="llm-key-last-error"
				>
					Jobs stopped reading your mail: the provider said "{summary.lastError}
					". Save a working key to start again.
				</p>
			) : null}
		</Card>
	);
}

function KeyForm({ replacing }: { replacing: boolean }) {
	const queryClient = useQueryClient();
	const [kind, setKind] = useState<Kind>("openai_compatible");
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [model, setModel] = useState("");
	const save = useMutation({
		mutationFn: (input: LlmKeyInput): Promise<SaveLlmKeyResult> =>
			saveLlmKey({ data: input }),
		onSuccess: async (result) => {
			if (!result.ok) return;
			setApiKey("");
			await Promise.all(
				[llmKeyKeys.all, meKeys.all, inboxKeys.all].map((queryKey) =>
					queryClient.invalidateQueries({ queryKey }),
				),
			);
		},
	});

	function submit(event: FormEvent) {
		event.preventDefault();
		save.mutate(
			kind === "anthropic"
				? { kind, apiKey, model }
				: { kind, baseUrl, apiKey, model },
		);
	}

	const refused = save.data && !save.data.ok ? save.data : null;
	return (
		<Card className="p-6">
			<h2 className="mb-1">
				{replacing ? "Replace the key" : "Add an LLM Key"}
			</h2>
			<p className="mb-5 max-w-prose text-sm text-mut">
				Jobs sorts your mail and writes Follow-up Replies on your own key, so
				the calls run on your account. Before saving, Jobs makes one test call
				with it.
			</p>
			<form className="flex flex-col gap-5" onSubmit={submit} noValidate>
				<fieldset className="flex flex-wrap gap-2">
					<legend className="mb-1.5 text-[13px] font-semibold text-mut">
						Provider
					</legend>
					{(Object.keys(KIND_NAMES) as Kind[]).map((k) => (
						<label
							key={k}
							className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold ${
								kind === k ? "border-a bg-wash text-a" : "border-line bg-paper"
							}`}
						>
							<input
								type="radio"
								name="llm-kind"
								className="accent-a"
								checked={kind === k}
								onChange={() => setKind(k)}
							/>
							{KIND_NAMES[k]}
						</label>
					))}
				</fieldset>
				{kind === "openai_compatible" ? (
					<Field
						id="llm-base-url"
						label="Base URL"
						hint={
							<>
								https only. Groq: https://api.groq.com/openai/v1 · OpenRouter:
								https://openrouter.ai/api/v1
							</>
						}
					>
						<input
							id="llm-base-url"
							className={controlClass}
							type="url"
							autoComplete="off"
							placeholder="https://api.groq.com/openai/v1"
							value={baseUrl}
							onChange={(e) => setBaseUrl(e.target.value)}
						/>
					</Field>
				) : null}
				<Field id="llm-api-key" label="Key">
					<input
						id="llm-api-key"
						className={controlClass}
						type="password"
						autoComplete="off"
						spellCheck={false}
						value={apiKey}
						onChange={(e) => setApiKey(e.target.value)}
					/>
				</Field>
				<Field
					id="llm-model"
					label="Model"
					hint={
						kind === "anthropic"
							? "For example claude-haiku-4-5."
							: "For example openai/gpt-oss-120b on Groq. Groq retired llama-3.3-70b-versatile on its free tier in August 2026."
					}
				>
					<input
						id="llm-model"
						className={controlClass}
						autoComplete="off"
						spellCheck={false}
						value={model}
						onChange={(e) => setModel(e.target.value)}
					/>
				</Field>
				{refused ? (
					<p
						role="alert"
						className="rounded-lg bg-wash px-4 py-3 text-sm text-bad"
						data-testid="llm-key-error"
					>
						Not saved.{" "}
						{refused.errorClass === "base_url" ? "" : "The provider said: "}
						{refused.message}
					</p>
				) : null}
				{save.isError ? (
					<p role="alert" className="text-sm text-bad">
						Not saved. Check every field and try again.
					</p>
				) : null}
				{save.data?.ok ? (
					<output className="text-sm font-semibold text-a">
						Saved. The test call worked.
					</output>
				) : null}
				<div>
					<Button type="submit" size="lg" disabled={save.isPending}>
						{save.isPending ? "Checking..." : "Check and save"}
					</Button>
				</div>
			</form>
		</Card>
	);
}

export function LlmKeyPanel() {
	const key = useQuery({
		queryKey: llmKeyKeys.all,
		queryFn: () => getLlmKey(),
	});
	if (key.isPending) return <p className="text-mut">Loading...</p>;
	if (key.isError) return <p role="alert">Could not load your LLM Key.</p>;
	return (
		<div className="flex flex-col gap-5">
			{key.data ? (
				<CurrentKey summary={key.data} />
			) : (
				<Card className="p-6" data-testid="llm-key-none">
					<p>
						No LLM Key yet. Without one, Jobs reads no mail; Roles and Market
						work as usual.
					</p>
				</Card>
			)}
			<KeyForm replacing={key.data !== null} />
		</div>
	);
}
