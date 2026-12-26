/**
 * The MIME of an approved Draft (`draft.send-in-thread`): a reply in the
 * recruiter's mail thread, with the Message-ID stored before the send, so
 * `draft.reconcile` can look for it in Sent. Built with nodemailer's
 * MailComposer, which encodes headers and the body.
 */
import MailComposer from "nodemailer/lib/mail-composer";

export interface ReplyMime {
	from: string;
	to: { name: string; address: string };
	/** The thread's subject; "Re: " is added once. */
	subject: string;
	text: string;
	/** Without brackets. */
	messageId: string;
	/** The recruiter message answered, without brackets. */
	inReplyTo: string;
	/** That message's own References, as stored (any brackets and spacing). */
	priorReferences: string | null;
	date: Date;
}

/** `<a@x> <b@y>` or `a@x b@y` to `["a@x", "b@y"]`. */
export function referenceIds(raw: string | null): string[] {
	if (!raw) return [];
	return raw
		.split(/[\s,]+/)
		.map((id) => id.trim().replace(/^<+|>+$/g, ""))
		.filter(Boolean);
}

export function replySubject(subject: string): string {
	return /^\s*re\s*:/i.test(subject) ? subject.trim() : `Re: ${subject.trim()}`;
}

export async function buildReply(reply: ReplyMime): Promise<Uint8Array> {
	const references = [
		...referenceIds(reply.priorReferences).filter(
			(id) => id !== reply.inReplyTo,
		),
		reply.inReplyTo,
	];
	const node = new MailComposer({
		from: reply.from,
		to: { name: reply.to.name, address: reply.to.address },
		subject: replySubject(reply.subject),
		text: reply.text,
		messageId: `<${reply.messageId}>`,
		inReplyTo: `<${reply.inReplyTo}>`,
		references: references.map((id) => `<${id}>`),
		date: reply.date,
	}).compile();
	const built = await node.build();
	return new Uint8Array(built);
}
