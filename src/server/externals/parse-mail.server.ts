/**
 * One RFC 822 message to a RawMessage, through mailparser. Used by the IMAP
 * and Gmail readers and by the fakes, so every reader gives the prefilter
 * and the LLM the same text. HTML-only messages come back as mailparser's
 * text rendering; the HTML itself is dropped.
 */
import { type AddressObject, simpleParser } from "mailparser";

import type { MailAddress, RawMessage } from "./types";

export interface MessageIds {
	imapUid?: number;
	uidValidity?: number;
	gmailId?: string;
	gmailThreadId?: string;
	/** When the message has no Date header: IMAP INTERNALDATE or Gmail internalDate. */
	receivedAt?: Date;
}

/** `<abc@x>` to `abc@x`. */
export function stripBrackets(id: string): string {
	return id.trim().replace(/^<+|>+$/g, "");
}

function addresses(
	value: AddressObject | AddressObject[] | undefined,
): MailAddress[] {
	const objects =
		value === undefined ? [] : Array.isArray(value) ? value : [value];
	const out: MailAddress[] = [];
	for (const object of objects)
		for (const entry of object.value) {
			for (const member of entry.group ?? [entry])
				if (member.address)
					out.push({
						address: member.address.toLowerCase(),
						name: member.name,
					});
		}
	return out;
}

function references(value: string | string[] | undefined): string[] {
	if (value === undefined) return [];
	const list = Array.isArray(value) ? value : value.split(/\s+/);
	return list.map(stripBrackets).filter(Boolean);
}

export async function parseRawMessage(
	source: Uint8Array | string,
	ids: MessageIds = {},
): Promise<RawMessage> {
	const parsed = await simpleParser(
		typeof source === "string" ? source : Buffer.from(source),
	);
	const header = (name: string): string | null => {
		const line = parsed.headerLines.find((h) => h.key === name)?.line;
		if (line === undefined) return null;
		const value = line.slice(line.indexOf(":") + 1).replace(/\r?\n\s+/g, " ");
		return value.trim() || null;
	};
	const messageId = parsed.messageId ? stripBrackets(parsed.messageId) : null;
	const key =
		messageId ??
		(ids.gmailId !== undefined
			? `gmail:${ids.gmailId}`
			: `imap:${ids.uidValidity ?? 0}:${ids.imapUid ?? 0}`);
	return {
		key,
		messageId,
		inReplyTo: parsed.inReplyTo ? stripBrackets(parsed.inReplyTo) : null,
		references: references(parsed.references),
		from: addresses(parsed.from)[0] ?? { address: "", name: "" },
		to: addresses(parsed.to),
		subject: parsed.subject ?? "",
		date: parsed.date ?? ids.receivedAt ?? new Date(0),
		text: (parsed.text ?? "").trim(),
		headers: {
			listUnsubscribe: header("list-unsubscribe"),
			autoSubmitted: header("auto-submitted"),
			precedence: header("precedence"),
		},
		gmailId: ids.gmailId ?? null,
		gmailThreadId: ids.gmailThreadId ?? null,
		imapUid: ids.imapUid ?? null,
	};
}
