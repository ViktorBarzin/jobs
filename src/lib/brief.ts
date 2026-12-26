/**
 * The Brief and the Auto Probe switch (spec 002 contracts/auto-probe.md):
 * the inputs of `saveBrief` and `setAutoProbe`, the answer of `getBrief`
 * and the write results. Pure zod, client-safe: the Settings form, the
 * server functions and the agent operations share these schemas.
 */
import { z } from "zod";

export const MAX_BRIEF = 2_000;
export const MIN_DAILY_CAP = 1;
export const MAX_DAILY_CAP = 50;
export const DEFAULT_DAILY_CAP = 10;

/** `saveBrief`: up to 2,000 characters; empty (after trimming) clears the Brief. */
export const briefInput = z.object({
	brief: z
		.string()
		.trim()
		.max(MAX_BRIEF, "at most 2,000 characters")
		.transform((text) => (text === "" ? null : text)),
});
export type BriefInput = z.input<typeof briefInput>;
export type BriefValues = z.output<typeof briefInput>;

/** `setAutoProbe`. */
export const autoProbeInput = z.object({
	enabled: z.boolean(),
	dailyCap: z
		.number()
		.int()
		.min(MIN_DAILY_CAP, "at least 1")
		.max(MAX_DAILY_CAP, "at most 50"),
});
export type AutoProbeInput = z.infer<typeof autoProbeInput>;

/** `getBrief`'s answer. */
export const briefState = z.object({
	brief: z.string().nullable(),
	autoProbe: z.object({
		enabled: z.boolean(),
		/** ISO 8601; null while off. */
		enabledAt: z.string().nullable(),
		dailyCap: z.number().int(),
	}),
	/** IANA name, e.g. `Europe/London`. */
	timeZone: z.string(),
	/** Auto Probes scheduled or sent on the User's local today (the cap count). */
	sentToday: z.number().int(),
});
export type BriefState = z.infer<typeof briefState>;

export const saveBriefResult = z.object({ ok: z.literal(true) });
export type SaveBriefResult = z.infer<typeof saveBriefResult>;

export const setAutoProbeResult = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true) }),
	z.object({ ok: z.literal(false), reason: z.literal("no_brief") }),
]);
export type SetAutoProbeResult = z.infer<typeof setAutoProbeResult>;
