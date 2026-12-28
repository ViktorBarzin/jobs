/**
 * The inputs of the Profile and LLM Key server functions, with the ranges
 * from data-model.md. Pure zod, client-safe: the forms use the same rules.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { probeTopicsInput } from "#/lib/probe-topics";
import { isIanaTimeZone } from "#/lib/send-window";

export const MAX_PAY_GBP = 10_000_000;
export const MAX_TARGET_LOCATIONS = 10;
export const MAX_STACK_ITEMS = 30;
export const MAX_PROBE_TEMPLATE = 4_000;

const money = z
	.number()
	.finite()
	.min(0, "must be 0 or more")
	.max(MAX_PAY_GBP, "must be at most £10,000,000")
	.nullable();

export const profileInput = z.object({
	level: z.enum(LEVEL_SLUGS).nullable(),
	currentPayGbp: money,
	floorGbp: money,
	targetLocations: z
		.array(
			z
				.string()
				.trim()
				.regex(/^[a-z0-9_-]{1,64}$/, "is not a location bucket"),
		)
		.max(MAX_TARGET_LOCATIONS, "at most 10 target locations")
		.transform((list) => [...new Set(list)]),
	stack: z
		.array(z.string().trim().min(1).max(60))
		.max(MAX_STACK_ITEMS, "at most 30 stack items")
		.transform((list) => [...new Set(list)]),
	probeTemplate: z
		.string()
		.trim()
		.min(1, "the Probe Reply template is empty")
		.max(MAX_PROBE_TEMPLATE),
	digestEnabled: z.boolean(),
	/** IANA name for the Auto Probe send window (spec 002 `autoprobe.time-zone`); omitted keeps the stored one. */
	timeZone: z
		.string()
		.trim()
		.refine(isIanaTimeZone, "is not a time zone, e.g. Europe/London")
		.optional(),
	/** `profile.probe-topics`: what the Probe Reply asks about; omitted keeps the stored ones. */
	probeTopics: probeTopicsInput.optional(),
});

export type ProfileInput = z.input<typeof profileInput>;
export type ProfileValues = z.output<typeof profileInput>;

const apiKey = z.string().trim().min(1, "the key is empty").max(1_000);
const model = z.string().trim().min(1, "name a model").max(200);

export const llmKeyInput = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("openai_compatible"),
		baseUrl: z.string().trim().min(1, "the base URL is empty").max(500),
		apiKey,
		model,
	}),
	z.object({ kind: z.literal("anthropic"), apiKey, model }),
]);

export type LlmKeyInput = z.input<typeof llmKeyInput>;
export type LlmKeyValues = z.output<typeof llmKeyInput>;
