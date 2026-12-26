/**
 * What Jobs reads from one Recruiter Thread message (`triage.extract-fields`,
 * contracts/llm.md "Extract"): the schema the model answers in, and the
 * rules code applies after it, because the model gets them wrong often
 * enough to matter. With a Brief, the thread's first extract also answers
 * its Fit and a one-line reason (spec 002 `fit.label`, contracts/auto-probe.md);
 * an answer without them reads as no Fit. Pure: no database, no network.
 */
import { z } from "zod";

import {
	isLevelSlug,
	LEVEL_SLUGS,
	type LevelSlug,
	mapLevel,
} from "#/lib/levels";
import type { PayRange, StatedPay } from "#/lib/pay";
import type { Fit } from "../db/schema.server";

const range = z.object({
	min: z.number().nullable(),
	max: z.number().nullable(),
});

export const extractSchema = z.object({
	recruiter_name: z.string().nullable(),
	recruiter_kind: z.enum(["agency", "in_house"]),
	/** The company hired FOR, not the agency. */
	company: z.string().nullable(),
	role_title: z.string().nullable(),
	level: z.enum(LEVEL_SLUGS).nullable(),
	location: z.string().nullable(),
	remote_policy: z.enum(["remote", "hybrid", "onsite"]).nullable(),
	stack: z.array(z.string()).max(30),
	pay: z.object({
		currency: z.string().length(3).nullable(),
		period: z.enum(["year", "day", "hour"]).nullable(),
		base: range,
		bonus: range,
		equity: range,
		total: range,
		/** The exact phrase quoted. */
		text: z.string().nullable(),
	}),
	summary: z.string().max(300),
	/** Against the User's Brief; asked for only when there is one. Absent reads as null. */
	fit: z.enum(["fit", "maybe", "not_fit"]).nullable().default(null),
	fit_reason: z.string().max(200).nullable().default(null),
});

export type ExtractAnswer = z.infer<typeof extractSchema>;

/** The extract after the code-side rules: what the thread and the Comp Point get. */
export interface Extracted {
	recruiterName: string | null;
	recruiterKind: "agency" | "in_house";
	company: string | null;
	roleTitle: string | null;
	level: LevelSlug | null;
	location: string | null;
	remotePolicy: "remote" | "hybrid" | "onsite" | null;
	stack: string[];
	/** Null when the message states no yearly amount. */
	pay: StatedPay | null;
	summary: string;
	/** Null when the model gave none; kept only when the request carried a Brief. */
	fit: Fit | null;
	/** One line; null whenever `fit` is. */
	fitReason: string | null;
}

/** Below this a yearly figure is read as thousands the model left unscaled ("£150k" as 150). */
const THOUSANDS_CEILING = 1000;

function emptyRange(r: PayRange): boolean {
	return r.min === null && r.max === null;
}

/** "k" values the model left as thousands become full amounts, judged on the range's max. */
function fixThousands(r: PayRange): PayRange {
	const top = r.max ?? r.min;
	if (top === null || top >= THOUSANDS_CEILING || top <= 0) return r;
	return {
		min: r.min === null ? null : r.min * 1000,
		max: r.max === null ? null : r.max * 1000,
	};
}

/** "a 15% target bonus", "bonus of 15%", "bonus up to 20%". */
const BONUS_PERCENT = [
	/(\d{1,2}(?:\.\d+)?)\s?%\s+(?:[a-z]+\s+){0,2}bonus/i,
	/bonus\s+(?:of|up\s+to|around|about|at)?\s*(\d{1,2}(?:\.\d+)?)\s?%/i,
];

function bonusPercent(text: string | null): number | null {
	if (!text) return null;
	for (const pattern of BONUS_PERCENT) {
		const match = pattern.exec(text);
		if (match?.[1]) {
			const value = Number(match[1]);
			if (value > 0 && value <= 100) return value / 100;
		}
	}
	return null;
}

function scale(value: number | null, by: number): number | null {
	return value === null ? null : Math.round(value * by);
}

/**
 * The code-side rules of contracts/llm.md: pay only when it is yearly;
 * thousands fixed; bonus from a stated percent of a known base; the level
 * from the legacy mapper when the model gave none.
 */
export function normaliseExtract(answer: ExtractAnswer): Extracted {
	const level =
		answer.level ??
		(answer.role_title ? mapLevel(answer.role_title).slug : null);
	return {
		recruiterName: answer.recruiter_name?.trim() || null,
		recruiterKind: answer.recruiter_kind,
		company: answer.company?.trim() || null,
		roleTitle: answer.role_title?.trim() || null,
		level: level !== null && isLevelSlug(level) ? level : null,
		location: answer.location?.trim() || null,
		remotePolicy: answer.remote_policy,
		stack: answer.stack.map((s) => s.trim()).filter(Boolean),
		pay: normalisePay(answer.pay),
		summary: answer.summary,
		fit: answer.fit,
		fitReason: answer.fit === null ? null : answer.fit_reason?.trim() || null,
	};
}

export function normalisePay(pay: ExtractAnswer["pay"]): StatedPay | null {
	// A day or hour rate is not a yearly figure; a missing period is read as yearly.
	if (pay.period === "day" || pay.period === "hour") return null;
	const base = fixThousands(pay.base);
	let bonus = fixThousands(pay.bonus);
	const equity = fixThousands(pay.equity);
	const total = fixThousands(pay.total);
	if (emptyRange(bonus) && !emptyRange(base)) {
		const percent = bonusPercent(pay.text);
		if (percent !== null)
			bonus = { min: scale(base.min, percent), max: scale(base.max, percent) };
	}
	const parts = { base, bonus, equity, total };
	if (Object.values(parts).every(emptyRange)) return null;
	return {
		currency: pay.currency ? pay.currency.toUpperCase() : null,
		base: emptyRange(base) ? null : base,
		bonus: emptyRange(bonus) ? null : bonus,
		equity: emptyRange(equity) ? null : equity,
		total: emptyRange(total) ? null : total,
		text: pay.text,
	};
}
