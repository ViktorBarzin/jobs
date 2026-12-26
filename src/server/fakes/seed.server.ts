/**
 * Test seeding behind the app's back, for the e2e stacks' control APIs and
 * for tests: a User who finished sign-up, and a Recruiter Thread with a
 * waiting Draft, published over NOTIFY or silently (the resync test).
 */
import type { SQL } from "bun";

import { app } from "#/app.config";
import { inboxKeys } from "#/lib/query-keys";
import { encryptSecret } from "../crypto.server";

export interface OnboardOptions {
	/** `own`: an encrypted LLM Key (an apiKey starting `fixture-refuse-` is refused by the fake). */
	llm: "own" | "none";
	apiKey?: string;
	level?: string | null;
	privacy?: boolean;
}

/** A Profile with the privacy page accepted, and an LLM Key when asked. */
export async function seedOnboarded(
	client: SQL,
	sub: string,
	options: OnboardOptions,
): Promise<void> {
	const accepted = options.privacy === false ? null : new Date();
	await client`
		insert into profiles (user_sub, level, privacy_accepted_at)
		values (${sub}, ${options.level === undefined ? "senior" : options.level}, ${accepted})
		on conflict (user_sub) do update
		set level = excluded.level, privacy_accepted_at = excluded.privacy_accepted_at`;
	if (options.llm === "own") {
		const secret = await encryptSecret(
			{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
			options.apiKey ?? "sk-fixture-own-key",
		);
		await client`
			insert into llm_keys (user_sub, kind, model, secret, checked_at)
			values (${sub}, 'anthropic', 'claude-fixture', ${Buffer.from(secret)}, now())
			on conflict (user_sub) do update set secret = excluded.secret`;
	}
}

export interface SeedThreadOptions {
	/** Publish `inboxKeys.all` to the User at COMMIT; false writes silently. */
	notify: boolean;
	company?: string;
	role?: string;
	recruiterName?: string;
	draftBody?: string;
}

/** A mailbox (reused), a Recruiter Thread, its first message and a waiting Probe Reply. */
export async function seedThread(
	client: SQL,
	sub: string,
	options: SeedThreadOptions,
): Promise<{ threadId: string; draftId: string; mailboxId: string }> {
	const company = options.company ?? "Helix Payments";
	const role = options.role ?? "Senior Platform Engineer";
	const recruiter = options.recruiterName ?? "Priya Shah";
	return client.begin(async (tx) => {
		const [mailbox] = (await tx`
			insert into mailboxes (user_sub, kind, address, status)
			values (${sub}, 'imap', ${`${sub.slice(0, 40)}@mailbox.example`.toLowerCase()}, 'connected')
			on conflict (user_sub, address) do update set status = excluded.status
			returning id`) as { id: string }[];
		if (!mailbox) throw new Error("no mailbox");
		const [thread] = (await tx`
			insert into recruiter_threads (user_sub, mailbox_id, subject, recruiter_name, recruiter_email,
				recruiter_kind, company_name, role_title, level, location, location_bucket, remote_policy,
				state, origin, last_recruiter_message_at, extract_status)
			values (${sub}, ${mailbox.id}, ${`${role} at ${company}`}, ${recruiter}, 'priya.shah@northbridge-talent.example',
				'agency', ${company}, ${role}, 'senior', 'London', 'london', 'hybrid',
				'waiting', 'live', now(), 'ok')
			returning id`) as { id: string }[];
		if (!thread) throw new Error("no thread");
		const [message] = (await tx`
			insert into thread_messages (thread_id, direction, rfc822_message_id, from_addr, from_name,
				to_addrs, subject, body_text, at)
			values (${thread.id}, 'in', ${`${crypto.randomUUID()}@fixtures.jobs.example`},
				'priya.shah@northbridge-talent.example', ${recruiter}, 'alex@candidate.example',
				${`${role} at ${company}`}, 'Hi Alex, a role you might like.', now())
			returning id`) as { id: string }[];
		if (!message) throw new Error("no message");
		const [draft] = (await tx`
			insert into drafts (thread_id, user_sub, kind, reply_to_message_id, body_generated, state)
			values (${thread.id}, ${sub}, 'probe', ${message.id},
				${options.draftBody ?? `Hi Priya,\n\nBefore I spend time on ${role} at ${company}, could you put the basics in writing?`},
				'waiting')
			returning id`) as { id: string }[];
		if (!draft) throw new Error("no draft");
		if (options.notify) {
			const payload = JSON.stringify({
				to: sub,
				event: { type: "invalidate", keys: [inboxKeys.all], source: null },
			});
			await tx`select pg_notify(${app.realtimeChannel}, ${payload})`;
		}
		return { threadId: thread.id, draftId: draft.id, mailboxId: mailbox.id };
	});
}
