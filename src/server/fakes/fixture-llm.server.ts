/**
 * The fixture LLM (test only): an LlmProvider that answers from JSON
 * fixtures and never calls a provider.
 *
 * Keying. A request is matched on its `purpose` and on the text between its
 * `<email>` and `</email>` markers, never on the prompt wording, so prompts
 * can change without touching a fixture. An entry names that text by
 * - `mail`: a corpus mail (corpus.server.ts) whose opening body text the
 *   email text contains, or
 * - `sha256`: the hex sha256 of the email text with whitespace collapsed
 *   (normaliseText), or
 * - `contains`: strings that must all appear in the whole user message
 *   (alone, for requests with no `<email>` markers such as research; or as
 *   an extra filter on top of `mail` or `sha256`, e.g. a Follow-up variant).
 *
 * Classify batches carry one `<email i="N">` block per item; each block is
 * matched on its own, and the fake answers `{ items: [{ i, ...answer }] }`.
 * An input no entry matches throws FixtureMissingError, so the test fails.
 *
 * Fixture files: every `src/**\/__fixtures__/llm/*.json`, each
 * `{ "entries": [ { purpose, mail?, sha256?, contains?, answer? | answers? | error? } ] }`.
 * `answers` gives successive answers, the last repeating (a regenerated
 * Draft); `error` throws an LlmError.
 *
 * Errors. `forBackend` refuses an apiKey starting `fixture-refuse-` with the
 * provider's own message (class `auth`). `scriptLlmErrors` queues errors for
 * the next calls (401, 402, OpenAI 429 insufficient_quota, Anthropic 400
 * usage limits, 503), which both the server and the worker see through the
 * state directory. Every call is recorded (`readLlmCalls`), so tests can
 * count calls and read every request body.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { decryptSecret } from "../crypto.server";
import { llmKeys, memberChecks } from "../db/schema.server";
import type { Db } from "../db.server";
import { LlmError } from "../externals/llm-error";
import { parseRawMessage } from "../externals/parse-mail.server";
import type {
	Backend,
	BackendKind,
	Llm,
	LlmErrorClass,
	LlmProvider,
	LlmRequest,
	Purpose,
} from "../externals/types";
import { corpusMails } from "./corpus.server";
import {
	CallLog,
	FixtureMissingError,
	fixtureFiles,
	normaliseText,
	readJson,
	sha256Hex,
	writeJson,
} from "./state.server";

export interface ScriptedError {
	class: LlmErrorClass;
	status: number | null;
	message: string;
}

/** The provider errors Q7 replays, with the class the adapter must give them. */
export const LLM_ERRORS = {
	auth401: {
		class: "auth",
		status: 401,
		message:
			"Incorrect API key provided. You can find your API key at https://platform.openai.com/account/api-keys.",
	},
	payment402: {
		class: "payment",
		status: 402,
		message:
			"Insufficient credits. Add more using https://openrouter.ai/settings/credits",
	},
	quota429: {
		class: "payment",
		status: 429,
		message:
			"You exceeded your current quota, please check your plan and billing details. (insufficient_quota)",
	},
	anthropicUsage400: {
		class: "payment",
		status: 400,
		message:
			"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.",
	},
	rateLimit429: {
		class: "rate_limit",
		status: 429,
		message: "Rate limit reached for requests",
	},
	unavailable503: {
		class: "transient",
		status: 503,
		message: "Service Unavailable",
	},
} as const satisfies Record<string, ScriptedError>;

interface FixtureEntry {
	purpose: Purpose;
	mail?: string;
	sha256?: string;
	contains?: string[];
	answer?: unknown;
	answers?: unknown[];
	error?: ScriptedError;
	note?: string;
	/** Where the entry came from, for error messages. */
	file: string;
	index: number;
}

export interface LlmCallRecord {
	at: string;
	/** The User the call ran for; null for a key under test. */
	sub: string | null;
	backend: BackendKind;
	model: string;
	purpose: Purpose;
	system: string;
	user: string;
	maxTokens: number;
	outcome: "ok" | "error" | "missing";
	errorClass: LlmErrorClass | null;
}

interface ScriptState {
	errors: (ScriptedError & { sub?: string; purpose?: Purpose })[];
}

export interface FixtureLlmOptions {
	/** For `forUser`: member_checks and llm_keys. */
	db: Db | null;
	/** FAKE_STATE_DIR; null keeps calls in memory and allows no scripted errors. */
	stateDir: string | null;
	/** Extra entries, ahead of the fixture files (unit tests). */
	entries?: Omit<FixtureEntry, "file" | "index">[];
}

export interface FixtureLlm extends LlmProvider {
	calls(): LlmCallRecord[];
}

const OPENING = 160;

interface MailNeedle {
	name: string;
	needle: string;
}

let loadedEntries: FixtureEntry[] | null = null;
let loadedNeedles: Promise<MailNeedle[]> | null = null;

function fileEntries(): FixtureEntry[] {
	if (loadedEntries) return loadedEntries;
	const all: FixtureEntry[] = [];
	for (const file of fixtureFiles("**/__fixtures__/llm/*.json")) {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as {
			entries?: Omit<FixtureEntry, "file" | "index">[];
		};
		(parsed.entries ?? []).forEach((entry, index) => {
			all.push({ ...entry, file, index });
		});
	}
	loadedEntries = all;
	return all;
}

/** Each corpus mail's opening body text, as the readers parse it. */
function mailNeedles(): Promise<MailNeedle[]> {
	loadedNeedles ??= (async () => {
		const needles: MailNeedle[] = [];
		for (const mail of corpusMails().values()) {
			const parsed = await parseRawMessage(readFileSync(mail.path));
			const needle = normaliseText(parsed.text).slice(0, OPENING);
			if (needle.length < 40)
				throw new Error(`corpus mail ${mail.name} has too little body text`);
			const clash = needles.find((n) => n.needle === needle);
			if (clash)
				throw new Error(
					`corpus mails ${clash.name} and ${mail.name} open alike`,
				);
			needles.push({ name: mail.name, needle });
		}
		return needles;
	})();
	return loadedNeedles;
}

interface EmailBlock {
	/** `i` from `<email i="N">`, else the block's position. */
	i: number;
	text: string;
}

function emailBlocks(user: string): EmailBlock[] {
	const blocks: EmailBlock[] = [];
	const pattern = /<email\b([^>]*)>([\s\S]*?)<\/email>/g;
	let index = 0;
	for (const match of user.matchAll(pattern)) {
		const attr = /\bi\s*=\s*"?(\d+)"?/.exec(match[1] ?? "");
		blocks.push({
			i: attr?.[1] !== undefined ? Number(attr[1]) : index,
			text: normaliseText(match[2] ?? ""),
		});
		index += 1;
	}
	return blocks;
}

function scriptFile(stateDir: string): string {
	return join(stateDir, "llm", "script.json");
}

function callsFile(stateDir: string | null): string | null {
	return stateDir === null ? null : join(stateDir, "llm", "calls.jsonl");
}

/** Queue errors for the next LLM calls (optionally only for one User or purpose). */
export function scriptLlmErrors(
	stateDir: string,
	errors: (ScriptedError & { sub?: string; purpose?: Purpose })[],
): void {
	const state = readJson<ScriptState>(scriptFile(stateDir), { errors: [] });
	writeJson(scriptFile(stateDir), { errors: [...state.errors, ...errors] });
}

export function clearLlmScript(stateDir: string): void {
	writeJson(scriptFile(stateDir), { errors: [] });
}

export function readLlmCalls(stateDir: string): LlmCallRecord[] {
	return new CallLog<LlmCallRecord>(callsFile(stateDir)).all();
}

function takeScripted(
	stateDir: string | null,
	sub: string | null,
	purpose: Purpose,
): ScriptedError | null {
	if (stateDir === null) return null;
	const state = readJson<ScriptState>(scriptFile(stateDir), { errors: [] });
	const at = state.errors.findIndex(
		(e) =>
			(e.sub === undefined || e.sub === sub) &&
			(e.purpose === undefined || e.purpose === purpose),
	);
	if (at === -1) return null;
	const [taken] = state.errors.splice(at, 1);
	writeJson(scriptFile(stateDir), state);
	return taken ?? null;
}

function counterFile(stateDir: string): string {
	return join(stateDir, "llm", "answered.json");
}

/**
 * The entry's next answer for `answers`. How many times each entry answered
 * is kept in the state dir, which the server and the worker share, or with
 * none in `answered`, one map per fixture LLM, so the extra entries of one
 * test never count another test's calls.
 */
function nextAnswer(
	entry: FixtureEntry,
	stateDir: string | null,
	answered: Map<string, number>,
): unknown {
	if (!entry.answers) return entry.answer;
	const id = `${entry.file}#${entry.index}`;
	let n: number;
	if (stateDir === null) {
		n = answered.get(id) ?? 0;
		answered.set(id, n + 1);
	} else {
		const counts = readJson<Record<string, number>>(counterFile(stateDir), {});
		n = counts[id] ?? 0;
		counts[id] = n + 1;
		writeJson(counterFile(stateDir), counts);
	}
	return entry.answers[Math.min(n, entry.answers.length - 1)];
}

export function createFixtureLlm(options: FixtureLlmOptions): FixtureLlm {
	const log = new CallLog<LlmCallRecord>(callsFile(options.stateDir));
	const answered = new Map<string, number>();
	const extra: FixtureEntry[] = (options.entries ?? []).map((entry, index) => ({
		...entry,
		file: "<options.entries>",
		index,
	}));
	const entries = () => [...extra, ...fileEntries()];

	async function matches(
		entry: FixtureEntry,
		emailText: string | null,
		user: string,
	): Promise<boolean> {
		if (entry.contains && !entry.contains.every((s) => user.includes(s)))
			return false;
		if (entry.sha256 !== undefined)
			return entry.sha256 === sha256Hex(emailText ?? normaliseText(user));
		if (entry.mail !== undefined) {
			if (emailText === null) return false;
			const needle = (await mailNeedles()).find((n) => n.name === entry.mail);
			if (!needle)
				throw new Error(
					`${entry.file} entry ${entry.index} names unknown mail ${entry.mail}`,
				);
			return emailText.includes(needle.needle);
		}
		return entry.contains !== undefined;
	}

	async function find(
		purpose: Purpose,
		emailText: string | null,
		user: string,
	): Promise<FixtureEntry> {
		for (const entry of entries())
			if (entry.purpose === purpose && (await matches(entry, emailText, user)))
				return entry;
		const shown = emailText ?? normaliseText(user);
		throw new FixtureMissingError(
			`no ${purpose} fixture for email text sha256 ${sha256Hex(shown)}: "${shown.slice(0, 120)}"`,
		);
	}

	function answerOf(entry: FixtureEntry): unknown {
		if (entry.error)
			throw new LlmError(
				entry.error.class,
				entry.error.status,
				entry.error.message,
			);
		return nextAnswer(entry, options.stateDir, answered);
	}

	/** The parsed answer: an object for json(), text for complete(). */
	async function respond(req: LlmRequest): Promise<unknown> {
		if (req.purpose === "key_check") {
			const blocks = emailBlocks(req.user);
			for (const entry of entries())
				if (
					entry.purpose === "key_check" &&
					(await matches(entry, blocks[0]?.text ?? null, req.user))
				)
					return answerOf(entry);
			return "OK";
		}
		const blocks = emailBlocks(req.user);
		if (req.purpose === "classify" && blocks.length > 0) {
			const items: unknown[] = [];
			for (const block of blocks) {
				const answer = answerOf(await find("classify", block.text, req.user));
				items.push({ i: block.i, ...(answer as Record<string, unknown>) });
			}
			return { items };
		}
		return answerOf(await find(req.purpose, blocks[0]?.text ?? null, req.user));
	}

	function bind(backend: Backend, sub: string | null): Llm {
		const model = backend.kind === "house" ? "sonnet" : backend.model;
		const refused =
			backend.kind !== "house" && backend.apiKey.startsWith("fixture-refuse-")
				? new LlmError(
						"auth",
						401,
						`Incorrect API key provided: ${backend.apiKey.slice(0, 10)}****. You can find your API key at https://platform.openai.com/account/api-keys.`,
					)
				: null;

		async function call(req: LlmRequest): Promise<unknown> {
			const record = (
				outcome: LlmCallRecord["outcome"],
				errorClass: LlmErrorClass | null,
			) =>
				log.append({
					at: new Date().toISOString(),
					sub,
					backend: backend.kind,
					model,
					purpose: req.purpose,
					system: req.system,
					user: req.user,
					maxTokens: req.maxTokens,
					outcome,
					errorClass,
				});
			try {
				if (refused) throw refused;
				const scripted = takeScripted(options.stateDir, sub, req.purpose);
				if (scripted)
					throw new LlmError(scripted.class, scripted.status, scripted.message);
				const answer = await respond(req);
				record("ok", null);
				return answer;
			} catch (err) {
				if (err instanceof LlmError) record("error", err.class);
				else record("missing", null);
				throw err;
			}
		}

		return {
			backend: backend.kind,
			model,
			async complete(req) {
				const answer = await call(req);
				return typeof answer === "string" ? answer : JSON.stringify(answer);
			},
			async json<T>(req: LlmRequest & { schema: z.ZodType<T> }): Promise<T> {
				const answer = await call(req);
				const value =
					typeof answer === "string" ? (JSON.parse(answer) as unknown) : answer;
				const parsed = req.schema.safeParse(value);
				if (!parsed.success)
					throw new LlmError(
						"bad_output",
						null,
						`fixture answer does not match the schema: ${parsed.error.message}`,
					);
				return parsed.data;
			},
		};
	}

	return {
		forBackend: (backend) => bind(backend, null),
		async forUser(sub) {
			const db = options.db;
			if (db === null) throw new Error("the fixture LLM has no database");
			const [check] = await db
				.select({ admin: memberChecks.admin })
				.from(memberChecks)
				.where(eq(memberChecks.sub, sub));
			if (check?.admin)
				return bind(
					{ kind: "house", url: "fixture://house", token: "fixture" },
					sub,
				);
			const [key] = await db
				.select()
				.from(llmKeys)
				.where(eq(llmKeys.userSub, sub));
			if (!key) return null;
			const apiKey = await decryptSecret(
				{ table: "llm_keys", column: "secret", rowId: sub, userSub: sub },
				key.secret,
			);
			const backend: Backend =
				key.kind === "anthropic"
					? { kind: "anthropic", apiKey, model: key.model }
					: {
							kind: "openai_compatible",
							baseUrl: key.baseUrl ?? "",
							apiKey,
							model: key.model,
						};
			return bind(backend, sub);
		},
		calls: () => log.all(),
	};
}
