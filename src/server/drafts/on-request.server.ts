/**
 * `thread.draft` (contracts/jobs.md): the Draft the User asked for with
 * Draft reply or Decline (`draft.on-request`). It answers the thread's last
 * recruiter message at any age, History threads included. `reply` writes
 * the Draft new mail would get, by the rule `thread.process` uses
 * (`writeDraft`), on the fields already stored on the thread, so it makes
 * no extract call; `decline` writes the polite decline.
 *
 * The Draft always waits for Approval: no `auto_send_at` and no Auto Probe
 * job (`draft.approval-required`). If a Draft is open it makes nothing; the
 * unique open Draft per thread (`drafts_one_open_per_thread`) also stops a
 * Draft that `thread.process` opened while this one was being written. An
 * ignored or sent Draft on the same message does not count. The LLM stop
 * rule is the one `thread.process` follows (`llm.stop-on-auth-error`).
 */
import { eq } from "drizzle-orm";
import { inboxKeys } from "#/lib/query-keys";
import {
	type Draft,
	drafts,
	type FollowUpVariant,
	mailboxes,
	OPEN_DRAFT_STATES,
	profiles,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import { isLlmError } from "../externals/llm-error";
import type { Payload } from "../jobs/queues.server";
import { publishToUser } from "../publish.server";
import type { WorkerDeps } from "../seams";
import { firstName } from "./compose";
import {
	type DraftText,
	earlierRecruiterMessages,
	guardInputOf,
	recentStop,
	stopRun,
	writeDraft,
} from "./draft-rule.server";
import { userFirstNameOf } from "./process.server";

export type DraftOnRequestOutcome =
	| { kind: "skipped"; reason: string }
	| { kind: "stopped"; error: string }
	| {
			kind: "done";
			draft: {
				id: string;
				kind: Draft["kind"];
				variant: FollowUpVariant | null;
			};
	  };

export async function draftOnRequest(
	deps: WorkerDeps,
	input: Payload<"thread.draft">,
): Promise<DraftOnRequestOutcome> {
	const { db } = deps;
	const [row] = await db
		.select({ thread: recruiterThreads, mailbox: mailboxes })
		.from(recruiterThreads)
		.innerJoin(mailboxes, eq(mailboxes.id, recruiterThreads.mailboxId))
		.where(eq(recruiterThreads.id, input.threadId));
	if (!row) return { kind: "skipped", reason: "no such thread" };
	const { thread, mailbox } = row;
	const sub = thread.userSub;

	const messages = await db
		.select()
		.from(threadMessages)
		.where(eq(threadMessages.threadId, thread.id))
		.orderBy(threadMessages.at);
	const message = messages.filter((m) => m.direction === "in").at(-1);
	if (!message) return { kind: "skipped", reason: "no recruiter message" };
	const history = await db
		.select({ state: drafts.state })
		.from(drafts)
		.where(eq(drafts.threadId, thread.id));
	if (history.some((d) => OPEN_DRAFT_STATES.includes(d.state)))
		return { kind: "skipped", reason: "a Draft is open" };

	const llm = await deps.externals.llm.forUser(sub);
	if (!llm) return { kind: "skipped", reason: "no LLM Key" };
	const stoppedBy = await recentStop(db, sub);
	if (stoppedBy) return { kind: "stopped", error: stoppedBy };

	const [profile] = await db
		.select()
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	let draft: DraftText;
	try {
		draft = await writeDraft(db, llm, {
			ask: input.kind,
			sentBefore: messages.some((m) => m.direction === "out"),
			fit: thread.fit,
			names: {
				recruiterFirstName: firstName(thread.recruiterName),
				company: thread.companyName,
				roleTitle: thread.roleTitle,
				userFirstName: userFirstNameOf(
					message.toAddrs,
					mailbox.address,
					message.bodyText,
				),
			},
			guard: guardInputOf(messages, profile ?? null),
			lastMessage: message,
			earlierMessages: earlierRecruiterMessages(messages, message),
			threadId: thread.id,
			pay: thread.statedPay,
			profile: profile ?? null,
			now: deps.clock.now(),
		});
	} catch (err) {
		if (isLlmError(err) && err.stopsRun)
			return stopRun(db, sub, err, "thread.draft");
		throw err;
	}

	return db.transaction(async (tx) => {
		const [inserted] = await tx
			.insert(drafts)
			.values({
				threadId: thread.id,
				userSub: sub,
				kind: draft.kind,
				variant: draft.variant,
				replyToMessageId: message.id,
				bodyGenerated: draft.body,
				source: draft.source,
				state: "waiting",
				autoSendAt: null,
			})
			.onConflictDoNothing()
			.returning({ id: drafts.id });
		if (!inserted) return { kind: "skipped", reason: "a Draft is open" };
		await tx
			.update(recruiterThreads)
			.set({ state: "waiting", updatedAt: new Date() })
			.where(eq(recruiterThreads.id, thread.id));
		await publishToUser(tx, sub, [inboxKeys.all, inboxKeys.thread(thread.id)]);
		return {
			kind: "done",
			draft: { id: inserted.id, kind: draft.kind, variant: draft.variant },
		};
	});
}
