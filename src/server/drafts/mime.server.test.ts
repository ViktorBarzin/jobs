/**
 * The reply's MIME (`draft.send-in-thread`): in the recruiter's thread, with
 * the Message-ID stored before the send.
 */
import { expect, test } from "bun:test";

import { parseRawMessage } from "../externals/parse-mail.server";
import { buildReply, referenceIds, replySubject } from "./mime.server";

test("draft.send-in-thread: the reply carries Message-ID, In-Reply-To, References and Re:", async () => {
	const raw = await buildReply({
		from: "alex.morgan@candidate.example",
		to: {
			name: "Priya Shah",
			address: "priya.shah@northbridge-talent.example",
		},
		subject: "Senior Platform Engineer at Helix Payments, London",
		text: "Hi Priya,\n\nCould you share the band?\n\nAlex",
		messageId: "11111111-2222@candidate.example",
		inReplyTo: "agency-band-gbp@fixtures.jobs.example",
		priorReferences: "<older@fixtures.jobs.example>",
		date: new Date("2026-12-26T12:00:00Z"),
	});
	const text = new TextDecoder().decode(raw);
	expect(text).toMatch(/^Message-ID: <11111111-2222@candidate\.example>$/m);
	expect(text).toMatch(
		/^In-Reply-To: <agency-band-gbp@fixtures\.jobs\.example>$/m,
	);
	expect(text).toMatch(
		/^References: <older@fixtures\.jobs\.example>\s+<agency-band-gbp@fixtures\.jobs\.example>$/m,
	);
	expect(text).toMatch(
		/^Subject: Re: Senior Platform Engineer at Helix Payments, London$/m,
	);
	expect(text).toMatch(/^From: alex\.morgan@candidate\.example$/m);
	const parsed = await parseRawMessage(raw);
	expect(parsed.text.trim()).toBe(
		"Hi Priya,\n\nCould you share the band?\n\nAlex",
	);
	expect(parsed.references).toEqual([
		"older@fixtures.jobs.example",
		"agency-band-gbp@fixtures.jobs.example",
	]);
});

test("Re: is added once and references parse in any spacing", () => {
	expect(replySubject("Re: Staff role")).toBe("Re: Staff role");
	expect(replySubject("RE:Staff role")).toBe("RE:Staff role");
	expect(replySubject("Staff role")).toBe("Re: Staff role");
	expect(referenceIds("<a@x>  <b@y>\n c@z")).toEqual(["a@x", "b@y", "c@z"]);
	expect(referenceIds(null)).toEqual([]);
});
