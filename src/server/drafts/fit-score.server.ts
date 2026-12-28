/**
 * The `outcome.fit-agrees` scorer (spec 002): the 20 labelled recruiter
 * mails in `__fixtures__/fit/`, each labelled by one plain rule of Viktor's
 * Brief (plan.md, Rollout) in its `X-Fit-Label` and `X-Fit-Rule` headers,
 * run through the real extract call with that Brief. Fit must match the
 * label on 16 or more.
 *
 * It takes any `Llm`. The tests pass the fixture LLM, so the default run
 * makes no live call; a run on the house model is a counted run the
 * operator starts on purpose (20 extract calls).
 */
import { readFileSync } from "node:fs";

import type { Fit } from "../db/schema.server";
import { isLlmError } from "../externals/llm-error";
import { parseRawMessage } from "../externals/parse-mail.server";
import type { Llm } from "../externals/types";
import { corpusMails } from "../fakes/corpus.server";
import { extractMessage } from "./generate.server";
import type { ExtractPromptInput, FitProfile } from "./prompts.server";

/** Viktor's Brief as the Rollout saves it. */
export const VIKTOR_BRIEF = `Looking for Staff roles. Senior only at £312k total or more.
Infra, platform and distributed systems; ML infra and AI platforms; trading and low latency; product backend.
Fit: AI labs and trading firms. Maybe: any other company.
London or remote UK, any office policy if the pay is right.
US move only at about £520k total or more; otherwise Maybe.
Agencies are treated like in-house.
Count cash and public RSUs; ignore private-company equity.
Not a fit: crypto or web3, gambling or betting, defence or weapons, contract or day-rate roles.`;

/** The Profile facts sent with it: never the Floor or current pay. */
export const VIKTOR_PROFILE: FitProfile = {
	level: "staff",
	targetLocations: ["London, United Kingdom", "Remote, United Kingdom"],
	stack: [],
};

/** outcome.fit-agrees: at least this many of the 20 must agree. */
export const FIT_AGREE_MIN = 16;

export interface FitCase {
	name: string;
	label: Fit;
	/** The rule of the Brief that gives the label. */
	rule: string;
	message: ExtractPromptInput;
}

export interface FitScoreRow {
	name: string;
	label: Fit;
	got: Fit | null;
	reason: string | null;
	/** Set when the call failed; the row counts as a disagreement. */
	error: string | null;
}

export interface FitScore {
	agreed: number;
	total: number;
	rows: FitScoreRow[];
}

const FIT_DIR = "/drafts/__fixtures__/fit/";
const LABELS: readonly Fit[] = ["fit", "maybe", "not_fit"];

function headerOf(source: string, name: string): string | null {
	const head = source.replace(/\r\n/g, "\n").split("\n\n")[0] ?? "";
	const match = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(head);
	return match?.[1]?.trim() ?? null;
}

function isFit(value: string | null): value is Fit {
	return LABELS.some((label) => label === value);
}

/** The labelled mails, by name. */
export async function fitCases(): Promise<FitCase[]> {
	const cases: FitCase[] = [];
	for (const mail of corpusMails().values()) {
		if (!mail.path.includes(FIT_DIR)) continue;
		const source = readFileSync(mail.path, "utf8");
		const label = headerOf(source, "X-Fit-Label");
		const rule = headerOf(source, "X-Fit-Rule");
		if (!isFit(label) || !rule)
			throw new Error(`${mail.name} lacks X-Fit-Label or X-Fit-Rule`);
		const parsed = await parseRawMessage(source);
		cases.push({
			name: mail.name,
			label,
			rule,
			message: {
				fromName: parsed.from.name,
				fromAddr: parsed.from.address,
				subject: parsed.subject,
				bodyText: parsed.text,
			},
		});
	}
	return cases.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * One extract per case, one after another. Bad output counts as a
 * disagreement; an auth, payment or rate-limit error stops the run at once,
 * so a refused key is never retried 20 times.
 */
export async function scoreFit(
	llm: Llm,
	cases: FitCase[],
	fit: { brief: string; profile: FitProfile } = {
		brief: VIKTOR_BRIEF,
		profile: VIKTOR_PROFILE,
	},
): Promise<FitScore> {
	const rows: FitScoreRow[] = [];
	for (const c of cases) {
		try {
			const extracted = await extractMessage(llm, c.message, fit);
			rows.push({
				name: c.name,
				label: c.label,
				got: extracted.fit,
				reason: extracted.fitReason,
				error: null,
			});
		} catch (err) {
			if (!isLlmError(err) || err.stopsRun) throw err;
			rows.push({
				name: c.name,
				label: c.label,
				got: null,
				reason: null,
				error: err.message,
			});
		}
	}
	return {
		agreed: rows.filter((r) => r.got === r.label).length,
		total: rows.length,
		rows,
	};
}
