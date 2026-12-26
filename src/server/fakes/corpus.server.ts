/**
 * The mail corpus: every `.eml` under `src/**\/__fixtures__/`, by file name
 * without `.eml` (names are unique across the tree). The shared corpus is
 * `src/server/fakes/__fixtures__/mail/` (quickstart.md, Q1 to Q7); a unit
 * may add its own beside its code.
 *
 * A corpus mail may carry `X-Fixture-Days-Ago: N`; when it is dropped into a
 * fake mailbox its Date becomes the fixture clock minus N days, so History
 * Scan tests stay true whatever the date.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { fixtureFiles } from "./state.server";

export interface CorpusMail {
	name: string;
	path: string;
}

let cache: Map<string, CorpusMail> | null = null;

export function corpusMails(): Map<string, CorpusMail> {
	if (cache) return cache;
	const mails = new Map<string, CorpusMail>();
	for (const path of fixtureFiles("**/__fixtures__/**/*.eml")) {
		const name = basename(path, ".eml");
		const other = mails.get(name);
		if (other)
			throw new Error(
				`two corpus mails named ${name}: ${other.path} and ${path}`,
			);
		mails.set(name, { name, path });
	}
	cache = mails;
	return mails;
}

/** The raw text of a corpus mail; throws for an unknown name. */
export function corpusSource(name: string): string {
	const mail = corpusMails().get(name);
	if (!mail) throw new Error(`no corpus mail named ${name}`);
	return readFileSync(mail.path, "utf8");
}

export interface PrepareOptions {
	/** The fixture clock's now. */
	now: Date;
	/** Overrides `X-Fixture-Days-Ago`. */
	daysAgo?: number;
	/** Headers to set, replacing any of the same name (e.g. In-Reply-To). */
	headers?: Record<string, string>;
}

const DAYS_AGO = "x-fixture-days-ago";

/** The message as it lands in a mailbox: Date rewritten and headers set. CRLF line ends. */
export function prepareEml(source: string, options: PrepareOptions): string {
	const text = source.replace(/\r\n/g, "\n");
	const split = text.indexOf("\n\n");
	const head = split === -1 ? text : text.slice(0, split);
	const body = split === -1 ? "" : text.slice(split + 2);
	// Unfold into one entry per header.
	const fields: string[] = [];
	for (const line of head.split("\n")) {
		if (/^[ \t]/.test(line) && fields.length > 0)
			fields[fields.length - 1] += `\n${line}`;
		else if (line !== "") fields.push(line);
	}
	const nameOf = (field: string) =>
		field.slice(0, field.indexOf(":")).trim().toLowerCase();
	const fieldValue = (field: string) =>
		field.slice(field.indexOf(":") + 1).trim();

	const stated = fields.find((f) => nameOf(f) === DAYS_AGO);
	const daysAgo =
		options.daysAgo ??
		(stated === undefined ? undefined : Number(fieldValue(stated)));
	const headers: Record<string, string> = { ...options.headers };
	if (daysAgo !== undefined && Number.isFinite(daysAgo))
		headers.Date = new Date(
			options.now.getTime() - daysAgo * 24 * 60 * 60 * 1000,
		).toUTCString();
	const replaced = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
	replaced.add(DAYS_AGO);
	const kept = fields.filter((f) => !replaced.has(nameOf(f)));
	for (const [name, value] of Object.entries(headers))
		kept.push(`${name}: ${value}`);
	return `${kept.join("\n")}\n\n${body}`.replace(/\n/g, "\r\n");
}
