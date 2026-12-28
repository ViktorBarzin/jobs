/**
 * The app's Drizzle schema (specs/001-jobs/data-model.md): the identity
 * tables from @viktorbarzin/auth plus Jobs's own. `bun run db:generate`
 * writes migrations to drizzle/. Migrations are additive (expand, then
 * contract in a later release), so the previous image stays a working
 * rollback.
 *
 * A User is keyed by `user_sub`, the OIDC `sub`. Every table holding a
 * User's data carries it, directly or through a parent with ON DELETE
 * CASCADE. Shared tables (companies, roles, job_sources, job_source_runs,
 * comp_points, market_buckets, levels, fx_rates, places, place_names) hold
 * no `user_sub`.
 */
import { sql } from "drizzle-orm";
import {
	bigint,
	bigserial,
	boolean,
	char,
	customType,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	primaryKey,
	serial,
	smallint,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";

import type { ApiKeyKind } from "#/lib/api-keys";
import type { InterviewState, Proposal, Round } from "#/lib/interview";
import type { StatedPay } from "#/lib/pay";
import type { PlaceKind } from "#/lib/places";
import { DEFAULT_PROBE_TEMPLATE } from "#/lib/probe-template";
import { DEFAULT_PROBE_TOPICS } from "#/lib/probe-topics";

export * from "@viktorbarzin/auth/schema";

const tz = { withTimezone: true, mode: "date" } as const;
/** Ciphertext (crypto.server.ts): key id, IV, ciphertext and tag. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
	dataType: () => "bytea",
	toDriver: (value) => value,
	fromDriver: (value) => new Uint8Array(value),
});
/** Money: yearly, in the original currency. */
const money = (name: string) =>
	numeric(name, { precision: 14, scale: 2, mode: "number" });
const userSub = () => varchar("user_sub", { length: 255 }).notNull();
const createdAt = () => timestamp("created_at", tz).defaultNow().notNull();

// ---------------------------------------------------------------------------
// Users and setup

/** Profile, one per User. */
export const profiles = pgTable("profiles", {
	userSub: varchar("user_sub", { length: 255 }).primaryKey(),
	/** One of the 7 `levels.slug`. */
	level: varchar("level", { length: 32 }),
	/** Total yearly pay; private. */
	currentPayGbp: money("current_pay_gbp"),
	/** The Floor; private (`profile.floor-private`). */
	floorGbp: money("floor_gbp"),
	/**
	 * Legacy location buckets, e.g. `london`, `remote_uk`. Read only by the
	 * previous release; `target_places` replaced it (migration 0011). Drop
	 * in a later release.
	 */
	targetLocations: text("target_locations")
		.array()
		.default(sql`'{}'::text[]`)
		.notNull(),
	/** Place ids (`profile.location-search`), e.g. `city:2643743`, `remote:GB`; at most 10. */
	targetPlaces: text("target_places")
		.array()
		.default(sql`'{}'::text[]`)
		.notNull(),
	stack: text("stack").array().default(sql`'{}'::text[]`).notNull(),
	probeTemplate: text("probe_template")
		.default(DEFAULT_PROBE_TEMPLATE)
		.notNull(),
	/**
	 * The Probe Topics (`profile.probe-topics`): `{ ticked, own }`. Typed
	 * unknown, so every read goes through `parseStoredProbeTopics` and every
	 * write through `validateProbeTopics`.
	 */
	probeTopics: jsonb("probe_topics").default(DEFAULT_PROBE_TOPICS).notNull(),
	digestEnabled: boolean("digest_enabled").default(true).notNull(),
	/** Set on the privacy page; a User without it is sent there first. */
	privacyAcceptedAt: timestamp("privacy_accepted_at", tz),
	/** The Brief (spec 002 `brief.edit`): at most 2,000 chars; empty is saved as null. */
	brief: text("brief"),
	/** IANA time zone for the Auto Probe send window (`autoprobe.time-zone`). */
	timeZone: varchar("time_zone", { length: 64 })
		.default("Europe/London")
		.notNull(),
	/** True only while `brief` is not null (`autoprobe.default-off`). */
	autoProbeEnabled: boolean("auto_probe_enabled").default(false).notNull(),
	/** When Auto Probe was switched on; mail before it is never Auto Probed. */
	autoProbeEnabledAt: timestamp("auto_probe_enabled_at", tz),
	/** 1 to 50 Auto Probes per local day (`autoprobe.daily-cap`). */
	autoProbeDailyCap: smallint("auto_probe_daily_cap").default(10).notNull(),
	createdAt: createdAt(),
	updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
});

export type LlmKeyKind = "openai_compatible" | "anthropic";

/** LLM Key, at most one per User. The Admin has none (house model). */
export const llmKeys = pgTable("llm_keys", {
	userSub: varchar("user_sub", { length: 255 }).primaryKey(),
	kind: varchar("kind", { length: 24 }).$type<LlmKeyKind>().notNull(),
	/** Required for `openai_compatible`, `https:` only. */
	baseUrl: text("base_url"),
	model: varchar("model", { length: 200 }).notNull(),
	/** AES-256-GCM (crypto.server.ts); AAD `llm_keys:secret:<user_sub>:<user_sub>`. */
	secret: bytea("secret").notNull(),
	/** The test call before saving. */
	checkedAt: timestamp("checked_at", tz).notNull(),
	/** Null when the last call worked; the Inbox shows it. */
	lastErrorClass: varchar("last_error_class", { length: 16 }),
	lastError: text("last_error"),
	lastErrorAt: timestamp("last_error_at", tz),
});

/** One row per LLM call, for the Admin's usage view. */
export const llmUsage = pgTable(
	"llm_usage",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		userSub: userSub(),
		/** classify, extract, follow_up, probe, research, key_check, interview */
		purpose: varchar("purpose", { length: 16 }).notNull(),
		/** house, openai_compatible, anthropic */
		backend: varchar("backend", { length: 24 }).notNull(),
		model: varchar("model", { length: 200 }).notNull(),
		ok: boolean("ok").notNull(),
		errorClass: varchar("error_class", { length: 16 }),
		latencyMs: integer("latency_ms").notNull(),
		at: timestamp("at", tz).defaultNow().notNull(),
	},
	(t) => [
		index("llm_usage_at_idx").on(t.at),
		index("llm_usage_user_sub_at_idx").on(t.userSub, t.at),
	],
);

// ---------------------------------------------------------------------------
// Mail

export type MailboxKind = "gmail" | "imap";
export type MailboxStatus = "connected" | "disconnected" | "error";
/** `skipped`: the User chose no History Scan (`history.skip`, months 0). */
export type HistoryState =
	| "not_started"
	| "running"
	| "done"
	| "failed"
	| "skipped";
/** Where a History Scan stopped, so a restarted scan resumes. */
export type HistoryCursor =
	| { kind: "gmail"; pageToken: string }
	| { kind: "imap"; uidValidity: number; lastUid: number };

/** Connected Mailbox. */
export const mailboxes = pgTable(
	"mailboxes",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userSub: userSub(),
		kind: varchar("kind", { length: 8 }).$type<MailboxKind>().notNull(),
		/** Lower case. */
		address: varchar("address", { length: 320 }).notNull(),
		status: varchar("status", { length: 16 }).$type<MailboxStatus>().notNull(),
		/** The last login or poll error shown in Settings. */
		statusDetail: text("status_detail"),
		imapHost: varchar("imap_host", { length: 253 }),
		imapPort: integer("imap_port"),
		smtpHost: varchar("smtp_host", { length: 253 }),
		smtpPort: integer("smtp_port"),
		username: varchar("username", { length: 320 }),
		/** IMAP/SMTP password or Google refresh token, encrypted; null when disconnected. */
		secret: bytea("secret"),
		/** sha256 of the Google `sub`; joins google_grant_ledger. */
		googleAccountHash: char("google_account_hash", { length: 64 }),
		gmailHistoryId: varchar("gmail_history_id", { length: 32 }),
		imapUidvalidity: bigint("imap_uidvalidity", { mode: "number" }),
		imapLastUid: bigint("imap_last_uid", { mode: "number" }),
		/** The `\Sent` special-use path, found at connect. */
		sentFolder: varchar("sent_folder", { length: 200 }),
		lastPolledAt: timestamp("last_polled_at", tz),
		/** 1, 3, 6 or 12; 0 means the User skipped the History Scan. */
		historyMonths: smallint("history_months").default(3).notNull(),
		historyState: varchar("history_state", { length: 12 })
			.$type<HistoryState>()
			.default("not_started")
			.notNull(),
		historyCursor: jsonb("history_cursor").$type<HistoryCursor>(),
		/** No Draft for a recruiter message older than this. */
		draftsNotBefore: timestamp("drafts_not_before", tz)
			.default(sql`now() - interval '14 days'`)
			.notNull(),
		/** The Digest mentions a disconnect once. */
		disconnectNotedAt: timestamp("disconnect_noted_at", tz),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("mailboxes_user_sub_address_key").on(t.userSub, t.address),
		index("mailboxes_status_idx").on(t.status),
	],
);

/** Lifetime ledger of Google accounts that completed consent (research R1). Never deleted. */
export const googleGrantLedger = pgTable("google_grant_ledger", {
	googleAccountHash: char("google_account_hash", { length: 64 }).primaryKey(),
	firstGrantedAt: timestamp("first_granted_at", tz).defaultNow().notNull(),
});

/** Google connect in flight; deleted on use, expired rows swept. */
export const oauthStates = pgTable("oauth_states", {
	state: varchar("state", { length: 64 }).primaryKey(),
	userSub: userSub(),
	codeVerifier: varchar("code_verifier", { length: 128 }).notNull(),
	historyMonths: smallint("history_months").notNull(),
	expiresAt: timestamp("expires_at", tz).notNull(),
});

/**
 * Every message a poll or History Scan decided (`mailbox.read-once`). The
 * key is the RFC 822 Message-ID without brackets, else `gmail:<id>` or
 * `imap:<uidvalidity>:<uid>`. Inserted in the same transaction as the
 * message's outcome.
 */
export const seenMessages = pgTable(
	"seen_messages",
	{
		mailboxId: uuid("mailbox_id")
			.notNull()
			.references(() => mailboxes.id, { onDelete: "cascade" }),
		messageKey: varchar("message_key", { length: 512 }).notNull(),
		seenAt: timestamp("seen_at", tz).defaultNow().notNull(),
	},
	(t) => [primaryKey({ columns: [t.mailboxId, t.messageKey] })],
);

export type RecruiterKind = "agency" | "in_house";
export type RemotePolicy = "remote" | "hybrid" | "onsite";
export type ThreadState = "waiting" | "replied" | "ignored" | "history";
export type ThreadOrigin = "live" | "history" | "migrated";
export type ExtractStatus = "ok" | "extract_failed" | "pending";
/** How a Recruiter Thread matches its User's Brief (spec 002 `fit.label`). */
export type Fit = "fit" | "maybe" | "not_fit";

/** Recruiter Thread. */
export const recruiterThreads = pgTable(
	"recruiter_threads",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userSub: userSub(),
		mailboxId: uuid("mailbox_id")
			.notNull()
			.references(() => mailboxes.id, { onDelete: "cascade" }),
		gmailThreadId: varchar("gmail_thread_id", { length: 32 }),
		subject: text("subject").notNull(),
		recruiterName: text("recruiter_name").notNull(),
		recruiterEmail: varchar("recruiter_email", { length: 320 }).notNull(),
		recruiterKind: varchar("recruiter_kind", { length: 8 })
			.$type<RecruiterKind>()
			.notNull(),
		/** As stated. */
		companyName: text("company_name"),
		/** Matched by slug. */
		companyId: integer("company_id").references(() => companies.id),
		roleTitle: text("role_title"),
		/** Canonical level. */
		level: varchar("level", { length: 32 }),
		location: text("location"),
		locationBucket: varchar("location_bucket", { length: 32 }),
		remotePolicy: varchar("remote_policy", { length: 8 }).$type<RemotePolicy>(),
		stack: text("stack").array().default(sql`'{}'::text[]`).notNull(),
		statedPay: jsonb("stated_pay").$type<StatedPay>(),
		/** One line. */
		summary: text("summary"),
		state: varchar("state", { length: 8 }).$type<ThreadState>().notNull(),
		origin: varchar("origin", { length: 8 }).$type<ThreadOrigin>().notNull(),
		lastRecruiterMessageAt: timestamp(
			"last_recruiter_message_at",
			tz,
		).notNull(),
		extractStatus: varchar("extract_status", { length: 16 })
			.$type<ExtractStatus>()
			.default("pending")
			.notNull(),
		/** Null without a Brief or when the extract failed; set once (`fit.set-once`). */
		fit: varchar("fit", { length: 8 }).$type<Fit>(),
		/** One line, shown only to the User. */
		fitReason: varchar("fit_reason", { length: 200 }),
		createdAt: createdAt(),
		updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
	},
	(t) => [
		index("recruiter_threads_user_state_last_idx").on(
			t.userSub,
			t.state,
			t.lastRecruiterMessageAt.desc(),
		),
		index("recruiter_threads_mailbox_gmail_thread_idx").on(
			t.mailboxId,
			t.gmailThreadId,
		),
		index("recruiter_threads_user_recruiter_email_idx").on(
			t.userSub,
			t.recruiterEmail,
		),
	],
);

export type MessageDirection = "in" | "out";

/** The messages of a Recruiter Thread. HTML is converted to text on read and not stored. */
export const threadMessages = pgTable(
	"thread_messages",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		threadId: uuid("thread_id")
			.notNull()
			.references(() => recruiterThreads.id, { onDelete: "cascade" }),
		direction: varchar("direction", { length: 3 })
			.$type<MessageDirection>()
			.notNull(),
		rfc822MessageId: varchar("rfc822_message_id", { length: 512 }).notNull(),
		inReplyTo: text("in_reply_to"),
		references: text("references"),
		fromAddr: text("from_addr").notNull(),
		fromName: text("from_name").notNull(),
		toAddrs: text("to_addrs").notNull(),
		subject: text("subject").notNull(),
		bodyText: text("body_text").notNull(),
		at: timestamp("at", tz).notNull(),
	},
	(t) => [
		uniqueIndex("thread_messages_thread_message_key").on(
			t.threadId,
			t.rfc822MessageId,
		),
	],
);

/** `decline`: the Not a fit reply (spec 002 `fit.decline-draft`); never Auto Probed. */
export type DraftKind = "probe" | "follow_up" | "decline";
/** The Follow-up order's variants (`draft.followup-order`); a decline Draft has `decline`. */
export const FOLLOW_UP_VARIANTS = [
	"ask_band",
	"ask_package",
	"ask_flex",
	"decline",
	"call",
] as const;
export type FollowUpVariant = (typeof FOLLOW_UP_VARIANTS)[number];
export type DraftState = "waiting" | "sending" | "sent" | "ignored" | "failed";
/** A Draft in one of these is open: at most one per thread (`drafts_one_open_per_thread`). */
export const OPEN_DRAFT_STATES: readonly DraftState[] = [
	"waiting",
	"sending",
	"failed",
];
/** Who moved a Draft to `sending`. */
export type SentBy = "approval" | "auto_probe";
/**
 * How a Draft's text was made: `model`, the model's text that passed every
 * check; `template`, a Probe Reply from the filled template after the
 * model's was refused or failed (`draft.probe-refusals`); `fixed`, a
 * Follow-up Reply or decline from its variant's fixed text. Only a `model`
 * Probe Reply may be an Auto Probe (spec 002 `autoprobe.model-text`).
 */
export const DRAFT_SOURCES = ["model", "template", "fixed"] as const;
export type DraftSource = (typeof DRAFT_SOURCES)[number];

/**
 * Draft. Two writers move a row to `sending`: the Approval
 * (`approveDraftFor` in inbox/inbox.server.ts, any kind) and the Auto Probe
 * (`runAutoProbe` in drafts/auto-probe.server.ts, kind `probe` only). At
 * most one open Draft (waiting, sending, failed) per thread.
 */
export const drafts = pgTable(
	"drafts",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		threadId: uuid("thread_id")
			.notNull()
			.references(() => recruiterThreads.id, { onDelete: "cascade" }),
		userSub: userSub(),
		kind: varchar("kind", { length: 12 }).$type<DraftKind>().notNull(),
		/** For `follow_up` only. */
		variant: varchar("variant", { length: 12 }).$type<FollowUpVariant>(),
		/** The recruiter message it answers. */
		replyToMessageId: uuid("reply_to_message_id")
			.notNull()
			.references(() => threadMessages.id, { onDelete: "cascade" }),
		bodyGenerated: text("body_generated").notNull(),
		/** As approved, edited or not. */
		bodySent: text("body_sent"),
		state: varchar("state", { length: 8 }).$type<DraftState>().notNull(),
		/** Generated and stored before the send. */
		outgoingMessageId: varchar("outgoing_message_id", { length: 512 }),
		sendError: text("send_error"),
		approvedAt: timestamp("approved_at", tz),
		sendingAt: timestamp("sending_at", tz),
		sentAt: timestamp("sent_at", tz),
		/** Set: a scheduled Auto Probe; null: needs Approval. Kept after the send. */
		autoSendAt: timestamp("auto_send_at", tz),
		/** Set on the move to `sending`. */
		sentBy: varchar("sent_by", { length: 12 }).$type<SentBy>(),
		/** How the text was made; null on Drafts made before it was recorded. */
		source: varchar("source", { length: 8 }).$type<DraftSource>(),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("drafts_one_open_per_thread")
			.on(t.threadId)
			.where(sql`${t.state} in ('waiting', 'sending', 'failed')`),
		index("drafts_user_sub_state_idx").on(t.userSub, t.state),
		/** The cap count and the due scan (spec 002 data-model). */
		index("drafts_auto_due")
			.on(t.userSub, t.autoSendAt)
			.where(sql`${t.autoSendAt} is not null`),
	],
);

export type ResearchState = "running" | "done" | "failed";

/** Company Research report; a `done` row younger than 24 hours is reused. */
export const companyResearch = pgTable(
	"company_research",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userSub: userSub(),
		/** Company slug, or the normalised name when no company row exists. */
		companyKey: varchar("company_key", { length: 200 }).notNull(),
		threadId: uuid("thread_id").references(() => recruiterThreads.id, {
			onDelete: "set null",
		}),
		/** Markdown; null while running. */
		report: text("report"),
		backend: varchar("backend", { length: 24 }).notNull(),
		model: varchar("model", { length: 200 }).notNull(),
		state: varchar("state", { length: 8 }).$type<ResearchState>().notNull(),
		error: text("error"),
		createdAt: createdAt(),
	},
	(t) => [
		index("company_research_user_company_created_idx").on(
			t.userSub,
			t.companyKey,
			t.createdAt.desc(),
		),
	],
);

/** One Digest per User per day (Europe/London), inserted before the send. */
export const digestSends = pgTable(
	"digest_sends",
	{
		userSub: userSub(),
		day: date("day", { mode: "string" }).notNull(),
		sentAt: timestamp("sent_at", tz),
		draftCount: integer("draft_count").default(0).notNull(),
		roleCount: integer("role_count").default(0).notNull(),
		error: text("error"),
	},
	(t) => [primaryKey({ columns: [t.userSub, t.day] })],
);

// ---------------------------------------------------------------------------
// Setup Interview and API Keys (specs 002 and 003)

/** Setup Interview (spec 002 data-model.md); at most one open per User (`interview.resume`). */
export const setupInterviews = pgTable(
	"setup_interviews",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userSub: userSub(),
		state: varchar("state", { length: 10 }).$type<InterviewState>().notNull(),
		rounds: jsonb("rounds")
			.$type<Round[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		proposal: jsonb("proposal").$type<Proposal>(),
		/** LLM error class and message while `failed`. */
		error: text("error"),
		createdAt: createdAt(),
		updatedAt: timestamp("updated_at", tz).defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("setup_interviews_one_open_per_user")
			.on(t.userSub)
			.where(sql`${t.state} in ('asking', 'thinking', 'proposed', 'failed')`),
	],
);

/** API Key (spec 003 data-model.md, ADR-0004): only the sha256 of the key is stored. */
export const apiKeys = pgTable(
	"api_keys",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userSub: userSub(),
		name: varchar("name", { length: 100 }).notNull(),
		kind: varchar("kind", { length: 4 }).$type<ApiKeyKind>().notNull(),
		/** sha256 hex of the whole key (`apikey.stored-hashed`). */
		hash: char("hash", { length: 64 }).notNull().unique(),
		/** `jobs_` plus the first 4 key characters. */
		hint: varchar("hint", { length: 12 }).notNull(),
		createdAt: createdAt(),
		/** Written at most once a minute per key. */
		lastUsedAt: timestamp("last_used_at", tz),
		/** Null for Never. */
		expiresAt: timestamp("expires_at", tz),
		revokedAt: timestamp("revoked_at", tz),
	},
	(t) => [
		index("api_keys_user_sub_created_idx").on(t.userSub, t.createdAt.desc()),
	],
);

/** Requests per bucket per minute (`api.rate-limit`); `maintenance.sweep` deletes rows over an hour old. */
export const apiRateCounts = pgTable(
	"api_rate_counts",
	{
		/** `key:<api_keys.id>` or `sub:<user_sub>`. */
		bucket: varchar("bucket", { length: 300 }).notNull(),
		minute: timestamp("minute", tz).notNull(),
		count: integer("count").notNull(),
	},
	(t) => [primaryKey({ columns: [t.bucket, t.minute] })],
);

// ---------------------------------------------------------------------------
// Roles and market (shared)

export type AtsType = "greenhouse" | "lever" | "ashby";
export type BoardStatus = "ok" | "not_found" | "error";

/** Company. */
export const companies = pgTable(
	"companies",
	{
		id: serial("id").primaryKey(),
		legacyId: integer("legacy_id").unique(),
		slug: varchar("slug", { length: 200 }).notNull().unique(),
		displayName: text("display_name").notNull(),
		atsType: varchar("ats_type", { length: 12 }).$type<AtsType>(),
		atsId: varchar("ats_id", { length: 200 }),
		boardStatus: varchar("board_status", { length: 12 }).$type<BoardStatus>(),
		/** Set to null when that User deletes their account. */
		addedBySub: varchar("added_by_sub", { length: 255 }),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("companies_ats_key")
			.on(t.atsType, t.atsId)
			.where(sql`${t.atsType} is not null and ${t.atsId} is not null`),
	],
);

export type JobSourceSlug =
	| "greenhouse"
	| "lever"
	| "ashby"
	| "hn"
	| "linkedin_guest"
	| "changedetection"
	| "levels_fyi"
	| "uk_robert_walters"
	| "uk_hays"
	| "recruiter_mail";
export type JobSourceProduces = "roles" | "comp_points";
export type JobSourceStatus = "ok" | "partial" | "blocked" | "failed";
/** A run's status: a source's statuses plus `skipped` when it is turned off. */
export type JobSourceRunStatus = JobSourceStatus | "running" | "skipped";

/** Job Source; seeded by migration (contracts/jobs.md). */
export const jobSources = pgTable("job_sources", {
	id: serial("id").primaryKey(),
	slug: varchar("slug", { length: 32 })
		.$type<JobSourceSlug>()
		.notNull()
		.unique(),
	produces: varchar("produces", { length: 12 })
		.$type<JobSourceProduces>()
		.notNull(),
	enabled: boolean("enabled").default(true).notNull(),
	/** Null for `recruiter_mail`, which is never scheduled. */
	cron: varchar("cron", { length: 32 }),
	lastRunAt: timestamp("last_run_at", tz),
	lastStatus: varchar("last_status", { length: 12 }).$type<JobSourceStatus>(),
	lastError: text("last_error"),
	lastCount: integer("last_count"),
});

/** One run of a Job Source: the evidence for `outcome.jobs-parity`. */
export const jobSourceRuns = pgTable(
	"job_source_runs",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		jobSourceId: integer("job_source_id")
			.notNull()
			.references(() => jobSources.id),
		startedAt: timestamp("started_at", tz).defaultNow().notNull(),
		finishedAt: timestamp("finished_at", tz),
		status: varchar("status", { length: 12 })
			.$type<JobSourceRunStatus>()
			.notNull(),
		requests: integer("requests").default(0).notNull(),
		rolesUpserted: integer("roles_upserted").default(0).notNull(),
		pointsUpserted: integer("points_upserted").default(0).notNull(),
		error: text("error"),
	},
	(t) => [
		index("job_source_runs_source_started_idx").on(
			t.jobSourceId,
			t.startedAt.desc(),
		),
	],
);

/** Role: one opening at one company, from a Job Source. */
export const roles = pgTable(
	"roles",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		companyId: integer("company_id")
			.notNull()
			.references(() => companies.id),
		jobSourceId: integer("job_source_id")
			.notNull()
			.references(() => jobSources.id),
		externalId: varchar("external_id", { length: 200 }).notNull(),
		title: text("title").notNull(),
		location: text("location").notNull(),
		/** Legacy `primary_location`. */
		locationBucket: varchar("location_bucket", { length: 32 }),
		remotePolicy: varchar("remote_policy", { length: 8 }).$type<RemotePolicy>(),
		/**
		 * The Places `location` names (`jobs.place-match`): a city with its
		 * country for office or hybrid work, `remote:*` for remote work. Null
		 * until `roles.match-places` matches it; empty when it names none.
		 */
		placeIds: text("place_ids").array(),
		/** From the level mapper. */
		level: varchar("level", { length: 32 }).notNull(),
		postedAt: timestamp("posted_at", tz),
		/** The original link. */
		applyUrl: text("apply_url").notNull(),
		description: text("description"),
		payMin: money("pay_min"),
		payMax: money("pay_max"),
		payCurrency: char("pay_currency", { length: 3 }),
		/** Legacy-compatible (research R7). */
		dedupKey: char("dedup_key", { length: 16 }).notNull(),
		firstSeenAt: timestamp("first_seen_at", tz).defaultNow().notNull(),
		lastSeenAt: timestamp("last_seen_at", tz).defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("roles_source_external_key").on(t.jobSourceId, t.externalId),
		index("roles_dedup_key_idx").on(t.dedupKey),
		index("roles_first_seen_idx").on(t.firstSeenAt.desc()),
		index("roles_location_level_idx").on(t.locationBucket, t.level),
		index("roles_company_idx").on(t.companyId),
		index("roles_place_ids_idx").using("gin", t.placeIds),
		index("roles_unmatched_places_idx")
			.on(t.id)
			.where(sql`${t.placeIds} is null`),
	],
);

/**
 * Place (`profile.location-search`): every city over 15,000 people and
 * every country from GeoNames (CC BY 4.0), and remote work from a country
 * or region. Loaded by migration (scripts/places/generate.ts); shared, no
 * `user_sub`.
 */
export const places = pgTable("places", {
	/** `city:<GeoNames id>`, `country:<CC>`, `remote:<CC>` or `remote:<EU|EMEA|APAC|any>`. */
	id: varchar("id", { length: 24 }).primaryKey(),
	kind: varchar("kind", { length: 8 }).$type<PlaceKind>().notNull(),
	/** The GeoNames name, e.g. "Zürich". */
	name: text("name").notNull(),
	/** What the UI shows: "Zürich, Switzerland", "Remote, Switzerland". */
	label: text("label").notNull(),
	/** Null only for the remote regions. */
	countryCode: char("country_code", { length: 2 }),
	/** Cities: GeoNames admin1 code and name, e.g. `CA`, "California". */
	admin1: varchar("admin1", { length: 20 }),
	admin1Name: text("admin1_name"),
	/** Countries: GeoNames continent, e.g. `EU`. */
	continent: char("continent", { length: 2 }),
	/** Remote Places: the remote regions that hold it, e.g. `{remote:EU,remote:EMEA,remote:any}`. */
	regions: text("regions").array().default(sql`'{}'::text[]`).notNull(),
	population: bigint("population", { mode: "number" }).default(0).notNull(),
});

/** The names a Place is searched and matched by, as `placeKey` keys. */
export const placeNames = pgTable(
	"place_names",
	{
		key: text("key").notNull(),
		placeId: varchar("place_id", { length: 24 })
			.notNull()
			.references(() => places.id, { onDelete: "cascade" }),
	},
	(t) => [
		primaryKey({ columns: [t.key, t.placeId] }),
		index("place_names_key_prefix_idx").on(t.key.op("text_pattern_ops")),
	],
);

/** The 7 canonical levels; seeded by migration (src/lib/levels.ts). */
export const levels = pgTable("levels", {
	slug: varchar("slug", { length: 32 }).primaryKey(),
	displayName: text("display_name").notNull(),
	rank: integer("rank").notNull(),
});

/** GBP per 1 unit of `currency` on `date`. */
export const fxRates = pgTable(
	"fx_rates",
	{
		date: date("date", { mode: "string" }).notNull(),
		currency: char("currency", { length: 3 }).notNull(),
		gbpRate: numeric("gbp_rate", {
			precision: 18,
			scale: 8,
			mode: "number",
		}).notNull(),
	},
	(t) => [primaryKey({ columns: [t.date, t.currency] })],
);

export type CompPointOrigin = "recruiter_mail" | "job_source";

/**
 * Comp Point. No column links it to a thread, a recruiter or a User
 * (ADR-0003); `seen_by_users` survives account deletion.
 */
export const compPoints = pgTable(
	"comp_points",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		origin: varchar("origin", { length: 16 })
			.$type<CompPointOrigin>()
			.notNull(),
		/** The `recruiter_mail` row for User points. */
		jobSourceId: integer("job_source_id")
			.notNull()
			.references(() => jobSources.id),
		/** Job Source points only. */
		externalKey: varchar("external_key", { length: 300 }),
		/** Recruiter-mail points only (research R9). */
		dedupeKey: char("dedupe_key", { length: 64 }),
		companyId: integer("company_id")
			.notNull()
			.references(() => companies.id),
		level: varchar("level", { length: 32 }),
		/** `unspecified` when unknown. */
		locationBucket: varchar("location_bucket", { length: 32 })
			.default("unspecified")
			.notNull(),
		/** The original currency (`market.fx-gbp`). */
		currency: char("currency", { length: 3 }).notNull(),
		baseMin: money("base_min"),
		baseMax: money("base_max"),
		bonusMin: money("bonus_min"),
		bonusMax: money("bonus_max"),
		equityMin: money("equity_min"),
		equityMax: money("equity_max"),
		totalMin: money("total_min"),
		totalMax: money("total_max"),
		/** First seen; the FX date. */
		observedOn: date("observed_on", { mode: "string" }).notNull(),
		lastSeenOn: date("last_seen_on", { mode: "string" }).notNull(),
		seenByUsers: integer("seen_by_users").default(0).notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("comp_points_dedupe_key")
			.on(t.dedupeKey)
			.where(sql`${t.dedupeKey} is not null`),
		uniqueIndex("comp_points_source_external_key")
			.on(t.jobSourceId, t.externalKey)
			.where(sql`${t.externalKey} is not null`),
		index("comp_points_bucket_idx").on(t.companyId, t.level, t.locationBucket),
	],
);

/** Which Users saw a Comp Point; deleted with the User. */
export const compPointSightings = pgTable(
	"comp_point_sightings",
	{
		compPointId: uuid("comp_point_id")
			.notNull()
			.references(() => compPoints.id, { onDelete: "cascade" }),
		userSub: userSub(),
		seenAt: timestamp("seen_at", tz).defaultNow().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.compPointId, t.userSub] }),
		index("comp_point_sightings_user_sub_idx").on(t.userSub),
	],
);

/** Distinct Users per Market Bucket; incremented once per User, never decremented. */
export const marketBuckets = pgTable(
	"market_buckets",
	{
		companyId: integer("company_id")
			.notNull()
			.references(() => companies.id),
		/** `''` when unknown, so the key has no nulls. */
		level: varchar("level", { length: 32 }).default("").notNull(),
		locationBucket: varchar("location_bucket", { length: 32 }).notNull(),
		userCount: integer("user_count").default(0).notNull(),
	},
	(t) => [primaryKey({ columns: [t.companyId, t.level, t.locationBucket] })],
);

export type Profile = typeof profiles.$inferSelect;
export type LlmKey = typeof llmKeys.$inferSelect;
export type Mailbox = typeof mailboxes.$inferSelect;
export type RecruiterThread = typeof recruiterThreads.$inferSelect;
export type ThreadMessage = typeof threadMessages.$inferSelect;
export type Draft = typeof drafts.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type JobSource = typeof jobSources.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type CompPoint = typeof compPoints.$inferSelect;
export type SetupInterview = typeof setupInterviews.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
