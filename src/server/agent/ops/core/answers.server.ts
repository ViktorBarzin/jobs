/**
 * The answers of the core operations as zod schemas (spec 003
 * contracts/operations.md): the JSON shape of each web server function's
 * return type. `answerOf<T>()(schema)` fails the typecheck unless the
 * schema's type and `Wire<T>` (T as JSON: dates are ISO strings) are
 * assignable both ways, so an answer cannot drift from the function it
 * mirrors. Every schema here is plain data: no transforms, so its input and
 * output types are the same.
 */
import { z } from "zod";

import { LEVEL_SLUGS } from "#/lib/levels";
import { probeTopicsShape } from "#/lib/probe-topics";
import { FOLLOW_UP_VARIANTS } from "../../../db/schema.server";

/** T as `JSON.stringify` writes it: a Date is its ISO string, readonly arrays are arrays. */
export type Wire<T> = T extends Date
	? string
	: T extends readonly (infer U)[]
		? Wire<U>[]
		: T extends object
			? { [K in keyof T]: Wire<T[K]> }
			: T;

/** A value as JSON, typed: Dates become ISO strings, as REST and MCP send them. */
export function wire<T>(value: T): Wire<T> {
	return JSON.parse(JSON.stringify(value)) as Wire<T>;
}

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Types `schema` against T: `answerOf<Profile>()(profileSchema)`. A schema
 * that does not match `Wire<T>` both ways needs a second argument, which
 * no caller has, so the mismatch is a type error at the definition.
 */
export function answerOf<T>() {
	return <S extends z.ZodType>(
		schema: S,
		..._exact: Same<z.input<S>, Wire<T>> extends true
			? []
			: [mismatch: { schema: z.input<S>; answer: Wire<T> }]
	): S => schema;
}

const iso = z.string().describe("ISO 8601");
const ok = z.object({ ok: z.literal(true) });
export const okAnswer = answerOf<{ ok: true }>()(ok);

// --- Me, Profile, LLM Key -------------------------------------------------

export const meAnswer = z.object({
	sub: z.string(),
	username: z.string(),
	isAdmin: z.boolean(),
	privacyAccepted: z.boolean(),
	hasProfile: z.boolean(),
	llm: z.enum(["house", "own", "none"]),
	mailboxCount: z.number(),
	gmailConnectOpen: z.boolean(),
	gmailConnect: z.enum(["open", "full", "off"]),
});

/** A Place (`profile.location-search`). */
export const placeAnswer = z.object({
	id: z
		.string()
		.describe("e.g. city:2643743, country:CH, remote:GB, remote:EU"),
	kind: z.enum(["city", "country", "remote"]),
	label: z.string().describe('e.g. "London, United Kingdom", "Remote, EU"'),
});

export const profileAnswer = z.object({
	level: z.enum(LEVEL_SLUGS).nullable(),
	currentPayGbp: z.number().nullable(),
	floorGbp: z.number().nullable(),
	targetPlaces: z
		.array(placeAnswer)
		.describe("Target locations; search_places finds Place ids."),
	stack: z.array(z.string()),
	probeTemplate: z.string(),
	digestEnabled: z.boolean(),
	timeZone: z.string(),
	probeTopics: probeTopicsShape.describe(
		"What the Probe Reply asks about: catalogue ids (pay_band always) and up to 5 own lines.",
	),
});

/** An own Probe Topic line the numbers guard refused: nothing was saved. */
export const topicsRefusedAnswer = z.object({
	ok: z.literal(false),
	refused: z
		.array(z.object({ index: z.number(), message: z.string() }))
		.describe(
			"Own lines that state a money amount or a number near the User's pay or Floor; index is the line's place in probeTopics.own.",
		),
});

export const savedProfileAnswer = z.discriminatedUnion("ok", [
	z.object({
		ok: z.literal(true),
		missingTopics: z
			.array(z.enum(["topics"]))
			.describe(
				'What the Probe Reply template lacks: "topics" when it has no {topics} placeholder. A warning; the Profile was saved.',
			),
	}),
	topicsRefusedAnswer,
]);

const llmErrorClass = z.enum([
	"auth",
	"payment",
	"rate_limit",
	"transient",
	"bad_output",
]);

export const llmKeyAnswer = z
	.object({
		kind: z.enum(["openai_compatible", "anthropic"]),
		baseUrl: z.string().nullable(),
		model: z.string(),
		checkedAt: iso,
		lastError: z.string().nullable(),
		lastErrorClass: llmErrorClass.nullable(),
	})
	.nullable();

export const saveLlmKeyAnswer = z.union([
	ok,
	z.object({
		ok: z.literal(false),
		errorClass: z.union([llmErrorClass, z.literal("base_url")]),
		message: z.string(),
	}),
]);

// --- Mailboxes ------------------------------------------------------------

export const mailboxesAnswer = z.array(
	z.object({
		id: z.string(),
		kind: z.enum(["gmail", "imap"]),
		address: z.string(),
		status: z.enum(["connected", "disconnected", "error"]),
		statusDetail: z.string().nullable(),
		lastPolledAt: iso.nullable(),
		historyMonths: z.number(),
		historyState: z.enum([
			"not_started",
			"running",
			"done",
			"failed",
			"skipped",
		]),
	}),
);

export const connectImapAnswer = z.union([
	z.object({ ok: z.literal(true), id: z.string() }),
	z.object({
		ok: z.literal(false),
		failed: z.enum(["imap", "smtp", "host"]),
		message: z.string(),
	}),
]);

export const gmailStartAnswer = z.object({
	url: z
		.string()
		.describe("Open in a browser signed in to Jobs to give Google consent."),
});

// --- Inbox and Drafts -----------------------------------------------------

const payRange = z.object({
	min: z.number().nullable(),
	max: z.number().nullable(),
});
const statedPay = z.object({
	currency: z.string().nullable(),
	base: payRange.nullable(),
	bonus: payRange.nullable(),
	equity: payRange.nullable(),
	total: payRange.nullable(),
	text: z.string().nullable(),
});

const draftState = z.enum(["waiting", "sending", "sent", "ignored", "failed"]);
const inboxDraft = z.object({
	id: z.string(),
	kind: z.enum(["probe", "follow_up", "decline"]),
	variant: z.enum(FOLLOW_UP_VARIANTS).nullable(),
	state: draftState,
	body: z.string(),
	sendError: z.string().nullable(),
	autoSendAt: iso
		.nullable()
		.describe(
			"When a scheduled Auto Probe sends; null when it needs Approval.",
		),
});

const threadFields = {
	id: z.string(),
	subject: z.string(),
	recruiterName: z.string(),
	recruiterKind: z.enum(["agency", "in_house"]),
	companyName: z.string().nullable(),
	roleTitle: z.string().nullable(),
	level: z.string().nullable(),
	location: z.string().nullable(),
	remotePolicy: z.enum(["remote", "hybrid", "onsite"]).nullable(),
	statedPay: statedPay.nullable(),
	state: z.enum(["waiting", "replied", "ignored", "history"]),
	fit: z.enum(["fit", "maybe", "not_fit"]).nullable(),
	fitReason: z.string().nullable(),
	lastRecruiterMessageAt: iso,
};

export const inboxPageAnswer = z.union([
	z.object({
		threads: z.array(
			z.object({ ...threadFields, draft: inboxDraft.nullable() }),
		),
		nextCursor: z.string().nullable(),
		waitingCount: z.number(),
		llmError: z
			.object({
				errorClass: z.string(),
				message: z.string(),
				at: iso.nullable(),
			})
			.nullable(),
	}),
	z.object({ blocked: z.literal("no_llm_key") }),
]);

export const draftChecksAnswer = z.array(
	z.object({
		id: z.enum(["no_numbers", "no_floor", "asks"]),
		label: z.string(),
		ok: z.boolean(),
		detail: z.array(z.string()),
	}),
);

const draftView = inboxDraft.extend({ createdAt: iso, sentAt: iso.nullable() });
const researchState = z.enum(["running", "done", "failed"]);

export const threadDetailAnswer = z.object({
	...threadFields,
	recruiterEmail: z.string(),
	stack: z.array(z.string()),
	summary: z.string().nullable(),
	extractStatus: z.enum(["ok", "extract_failed", "pending"]),
	messages: z.array(
		z.object({
			id: z.string(),
			direction: z.enum(["in", "out"]),
			fromName: z.string(),
			fromAddr: z.string(),
			at: iso,
			bodyText: z.string(),
		}),
	),
	drafts: z.array(draftView),
	draft: draftView
		.extend({
			checks: draftChecksAnswer,
			undoUntil: iso.nullable(),
		})
		.nullable(),
	research: z
		.object({
			id: z.string(),
			state: researchState,
			report: z.string().nullable(),
			error: z.string().nullable(),
			createdAt: iso,
		})
		.nullable(),
});

export const approveAnswer = z.union([
	z.object({ ok: z.literal(true), undoUntil: iso }),
	z.object({ ok: z.literal(false), reason: z.literal("not_waiting") }),
	z.object({
		ok: z.literal(false),
		reason: z.literal("numbers"),
		matched: z.array(z.string()),
	}),
]);

export const ignoreAnswer = z.union([
	ok,
	z.object({ ok: z.literal(false), reason: z.literal("not_waiting") }),
]);

export const undoAnswer = z.union([
	ok,
	z.object({ ok: z.literal(false), reason: z.literal("too_late") }),
]);

export const requestDraftAnswer = z.union([
	ok,
	z.object({ ok: z.literal(false), reason: z.literal("draft_open") }),
]);

export const cancelAutoProbeAnswer = z.union([
	ok,
	z.object({ ok: z.literal(false), reason: z.literal("not_scheduled") }),
]);

// --- Company Research -----------------------------------------------------

export const researchAnswer = z.object({
	company: z.string().nullable(),
	report: z
		.object({
			id: z.string(),
			state: researchState,
			markdown: z.string().nullable(),
			error: z.string().nullable(),
			createdAt: iso,
		})
		.nullable(),
});

export const requestResearchAnswer = z.object({
	id: z.string(),
	cached: z.boolean(),
});

// --- Roles and Market -----------------------------------------------------

const jobSourceSlug = z.enum([
	"greenhouse",
	"lever",
	"ashby",
	"hn",
	"linkedin_guest",
	"changedetection",
	"levels_fyi",
	"uk_robert_walters",
	"uk_hays",
	"recruiter_mail",
]);

export const rolesPageAnswer = z.object({
	roles: z.array(
		z.object({
			id: z.number(),
			company: z.string(),
			title: z.string(),
			location: z.string(),
			remotePolicy: z.enum(["remote", "hybrid", "onsite"]).nullable(),
			level: z.string(),
			pay: z
				.object({
					min: z.number().nullable(),
					max: z.number().nullable(),
					currency: z.string(),
					gbpMin: z.number().nullable(),
					gbpMax: z.number().nullable(),
				})
				.nullable(),
			applyUrl: z.string(),
			firstSeenAt: iso,
			source: jobSourceSlug,
		}),
	),
	nextCursor: z.string().nullable(),
});

export const sourceNoticesAnswer = z.array(
	z.object({
		slug: jobSourceSlug,
		status: z.enum(["blocked", "failed"]),
		since: iso.nullable(),
	}),
);

export const addCompanyAnswer = z.union([
	z.object({
		ok: z.literal(true),
		company: z.object({
			id: z.number(),
			slug: z.string(),
			displayName: z.string(),
			atsType: z.enum(["greenhouse", "lever", "ashby"]),
			atsId: z.string(),
		}),
	}),
	z.object({
		ok: z.literal(false),
		reason: z.literal("unsupported_board"),
		supported: z.array(z.string()),
	}),
	z.object({
		ok: z.literal(false),
		reason: z.literal("exists"),
		company: z.string(),
	}),
]);

const moneyStats = z
	.object({ median: z.number(), min: z.number(), max: z.number() })
	.nullable();

export const marketAnswer = z.object({
	buckets: z.array(
		z.object({
			company: z.string(),
			level: z.string(),
			location: z.string(),
			points: z.number(),
			base: moneyStats,
			bonus: moneyStats,
			equity: moneyStats,
			total: moneyStats,
		}),
	),
	hidden: z.array(
		z.object({ company: z.string(), level: z.string(), location: z.string() }),
	),
	hiddenSingleUser: z.number(),
});

// --- Account and Admin ----------------------------------------------------

export const deletedAnswer = z.object({ deleted: z.literal(true) });

export const adminUsageAnswer = z.object({
	days: z.union([z.literal(7), z.literal(30)]),
	users: z.number(),
	mailboxes: z.object({ gmail: z.number(), imap: z.number() }),
	googleGrants: z.number(),
	llmCalls: z.array(
		z.object({
			backend: z.string(),
			purpose: z.string(),
			ok: z.boolean(),
			count: z.number(),
		}),
	),
	drafts: z.object({
		waiting: z.number(),
		sent: z.number(),
		ignored: z.number(),
		failed: z.number(),
	}),
});

const jobSourceStatus = z.enum(["ok", "partial", "blocked", "failed"]);

export const jobSourcesAnswer = z.array(
	z.object({
		slug: jobSourceSlug,
		produces: z.enum(["roles", "comp_points"]),
		enabled: z.boolean(),
		cron: z.string().nullable(),
		lastRunAt: iso.nullable(),
		lastStatus: jobSourceStatus.nullable(),
		lastError: z.string().nullable(),
		lastCount: z.number().nullable(),
		queue: z
			.enum([
				"collect.ats",
				"collect.hn",
				"collect.linkedin_guest",
				"collect.levels_fyi",
				"collect.uk_surveys",
			])
			.nullable(),
		runs: z.array(
			z.object({
				startedAt: iso,
				finishedAt: iso.nullable(),
				status: z.union([jobSourceStatus, z.enum(["running", "skipped"])]),
				requests: z.number(),
				rolesUpserted: z.number(),
				pointsUpserted: z.number(),
				error: z.string().nullable(),
			}),
		),
	}),
);

export const rekeyAnswer = z.object({
	rewritten: z.number(),
	remainingOnOldKey: z.number(),
});

export const syncAnswer = z.object({
	created: z.number(),
	existing: z.number(),
	updated: z.number(),
});

export { jobSourceSlug };
