/**
 * Which Recruiter Thread a new message joins (data-model.md, "Joining a
 * thread"), in order: the thread holding its In-Reply-To or a References
 * id (a recruiter message, or a reply Jobs sent); the Gmail threadId; or a
 * thread of the same User with the same recruiter address about the same
 * company and role, whose last recruiter message is within 90 days (edge
 * case "a recruiter mails twice about the same role").
 *
 * The new message is not extracted yet (thread.process does that), so
 * "the same company and role" is judged on its subject and text: both the
 * thread's company and role title appear in them. A thread not extracted
 * yet is matched on its subject instead, with Re:, Fwd: and "Following up:"
 * prefixes removed.
 */
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";

import {
	drafts,
	type RecruiterThread,
	recruiterThreads,
	threadMessages,
} from "../db/schema.server";
import type { Db, Tx } from "../db.server";
import type { RawMessage } from "../externals/types";

export const SAME_ROLE_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_SUBJECT = 8;

/** Lower case, letters and digits only, single spaces. */
export function normaliseForMatch(text: string): string {
	return text
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

const PREFIX =
	/^\s*(re|fw|fwd|aw|wg|sv|tr|following up|follow up|follow-up|reminder|bump|update)\s*(\[\d+\])?\s*:\s*/i;

/** The subject without reply, forward and follow-up prefixes. */
export function baseSubject(subject: string): string {
	let out = subject;
	for (let i = 0; i < 10; i++) {
		const next = out.replace(PREFIX, "");
		if (next === out) break;
		out = next;
	}
	return out.trim();
}

type RoleFields = Pick<
	RecruiterThread,
	"companyName" | "roleTitle" | "subject"
>;

/** Whether the message is about the thread's company and role (see the module comment). */
export function sameRole(
	thread: RoleFields,
	message: Pick<RawMessage, "subject" | "text">,
): boolean {
	if (thread.companyName && thread.roleTitle) {
		const hay = ` ${normaliseForMatch(`${message.subject} ${message.text}`)} `;
		const company = normaliseForMatch(thread.companyName);
		const role = normaliseForMatch(thread.roleTitle);
		return (
			company.length > 0 &&
			role.length > 0 &&
			hay.includes(` ${company} `) &&
			hay.includes(` ${role} `)
		);
	}
	const a = normaliseForMatch(baseSubject(thread.subject));
	const b = normaliseForMatch(baseSubject(message.subject));
	if (a.length < MIN_SUBJECT || b.length < MIN_SUBJECT) return false;
	return a === b || a.includes(b) || b.includes(a);
}

export interface ThreadOwner {
	id: string;
	userSub: string;
}

/** The id of the Recruiter Thread the message joins, or null for a new one. */
export async function findThread(
	db: Db | Tx,
	mailbox: ThreadOwner,
	message: RawMessage,
): Promise<string | null> {
	const ids = [message.inReplyTo, ...message.references].filter(
		(id): id is string => Boolean(id),
	);
	if (ids.length > 0) {
		const [byMessage] = await db
			.select({ id: recruiterThreads.id })
			.from(threadMessages)
			.innerJoin(
				recruiterThreads,
				eq(recruiterThreads.id, threadMessages.threadId),
			)
			.where(
				and(
					eq(recruiterThreads.userSub, mailbox.userSub),
					eq(recruiterThreads.mailboxId, mailbox.id),
					inArray(threadMessages.rfc822MessageId, ids),
				),
			)
			.limit(1);
		if (byMessage) return byMessage.id;
		// A reply to a Draft whose send is not confirmed yet.
		const [byDraft] = await db
			.select({ id: drafts.threadId })
			.from(drafts)
			.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
			.where(
				and(
					eq(drafts.userSub, mailbox.userSub),
					eq(recruiterThreads.mailboxId, mailbox.id),
					inArray(drafts.outgoingMessageId, ids),
				),
			)
			.limit(1);
		if (byDraft) return byDraft.id;
	}
	if (message.gmailThreadId) {
		const [byGmail] = await db
			.select({ id: recruiterThreads.id })
			.from(recruiterThreads)
			.where(
				and(
					eq(recruiterThreads.userSub, mailbox.userSub),
					eq(recruiterThreads.mailboxId, mailbox.id),
					eq(recruiterThreads.gmailThreadId, message.gmailThreadId),
				),
			)
			.limit(1);
		if (byGmail) return byGmail.id;
	}
	const from = message.from.address.toLowerCase();
	if (!from) return null;
	const window = SAME_ROLE_WINDOW_DAYS * DAY_MS;
	const candidates = await db
		.select({
			id: recruiterThreads.id,
			companyName: recruiterThreads.companyName,
			roleTitle: recruiterThreads.roleTitle,
			subject: recruiterThreads.subject,
		})
		.from(recruiterThreads)
		.where(
			and(
				eq(recruiterThreads.userSub, mailbox.userSub),
				eq(sql`lower(${recruiterThreads.recruiterEmail})`, from),
				gte(
					recruiterThreads.lastRecruiterMessageAt,
					new Date(message.date.getTime() - window),
				),
				lte(
					recruiterThreads.lastRecruiterMessageAt,
					new Date(message.date.getTime() + window),
				),
			),
		)
		.orderBy(desc(recruiterThreads.lastRecruiterMessageAt));
	return candidates.find((thread) => sameRole(thread, message))?.id ?? null;
}
