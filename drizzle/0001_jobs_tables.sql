CREATE TABLE "comp_point_sightings" (
	"comp_point_id" uuid NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comp_point_sightings_comp_point_id_user_sub_pk" PRIMARY KEY("comp_point_id","user_sub")
);
--> statement-breakpoint
CREATE TABLE "comp_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"origin" varchar(16) NOT NULL,
	"job_source_id" integer NOT NULL,
	"external_key" varchar(300),
	"dedupe_key" char(64),
	"company_id" integer NOT NULL,
	"level" varchar(32),
	"location_bucket" varchar(32) DEFAULT 'unspecified' NOT NULL,
	"currency" char(3) NOT NULL,
	"base_min" numeric(14, 2),
	"base_max" numeric(14, 2),
	"bonus_min" numeric(14, 2),
	"bonus_max" numeric(14, 2),
	"equity_min" numeric(14, 2),
	"equity_max" numeric(14, 2),
	"total_min" numeric(14, 2),
	"total_max" numeric(14, 2),
	"observed_on" date NOT NULL,
	"last_seen_on" date NOT NULL,
	"seen_by_users" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" serial PRIMARY KEY NOT NULL,
	"legacy_id" integer,
	"slug" varchar(200) NOT NULL,
	"display_name" text NOT NULL,
	"ats_type" varchar(12),
	"ats_id" varchar(200),
	"board_status" varchar(12),
	"added_by_sub" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "companies_legacy_id_unique" UNIQUE("legacy_id"),
	CONSTRAINT "companies_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "company_research" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"company_key" varchar(200) NOT NULL,
	"thread_id" uuid,
	"report" text,
	"backend" varchar(24) NOT NULL,
	"model" varchar(200) NOT NULL,
	"state" varchar(8) NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "digest_sends" (
	"user_sub" varchar(255) NOT NULL,
	"day" date NOT NULL,
	"sent_at" timestamp with time zone,
	"draft_count" integer DEFAULT 0 NOT NULL,
	"role_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	CONSTRAINT "digest_sends_user_sub_day_pk" PRIMARY KEY("user_sub","day")
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"kind" varchar(12) NOT NULL,
	"variant" varchar(12),
	"reply_to_message_id" uuid NOT NULL,
	"body_generated" text NOT NULL,
	"body_sent" text,
	"state" varchar(8) NOT NULL,
	"outgoing_message_id" varchar(512),
	"send_error" text,
	"approved_at" timestamp with time zone,
	"sending_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"date" date NOT NULL,
	"currency" char(3) NOT NULL,
	"gbp_rate" numeric(18, 8) NOT NULL,
	CONSTRAINT "fx_rates_date_currency_pk" PRIMARY KEY("date","currency")
);
--> statement-breakpoint
CREATE TABLE "google_grant_ledger" (
	"google_account_hash" char(64) PRIMARY KEY NOT NULL,
	"first_granted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_source_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_source_id" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" varchar(12) NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"roles_upserted" integer DEFAULT 0 NOT NULL,
	"points_upserted" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "job_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" varchar(32) NOT NULL,
	"produces" varchar(12) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"cron" varchar(32),
	"last_run_at" timestamp with time zone,
	"last_status" varchar(12),
	"last_error" text,
	"last_count" integer,
	CONSTRAINT "job_sources_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "levels" (
	"slug" varchar(32) PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"rank" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_keys" (
	"user_sub" varchar(255) PRIMARY KEY NOT NULL,
	"kind" varchar(24) NOT NULL,
	"base_url" text,
	"model" varchar(200) NOT NULL,
	"secret" "bytea" NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"last_error_class" varchar(16),
	"last_error" text,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"purpose" varchar(16) NOT NULL,
	"backend" varchar(24) NOT NULL,
	"model" varchar(200) NOT NULL,
	"ok" boolean NOT NULL,
	"error_class" varchar(16),
	"latency_ms" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mailboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"kind" varchar(8) NOT NULL,
	"address" varchar(320) NOT NULL,
	"status" varchar(16) NOT NULL,
	"status_detail" text,
	"imap_host" varchar(253),
	"imap_port" integer,
	"smtp_host" varchar(253),
	"smtp_port" integer,
	"username" varchar(320),
	"secret" "bytea",
	"google_account_hash" char(64),
	"gmail_history_id" varchar(32),
	"imap_uidvalidity" bigint,
	"imap_last_uid" bigint,
	"sent_folder" varchar(200),
	"last_polled_at" timestamp with time zone,
	"history_months" smallint DEFAULT 3 NOT NULL,
	"history_state" varchar(12) DEFAULT 'not_started' NOT NULL,
	"history_cursor" jsonb,
	"drafts_not_before" timestamp with time zone DEFAULT now() - interval '14 days' NOT NULL,
	"disconnect_noted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_buckets" (
	"company_id" integer NOT NULL,
	"level" varchar(32) DEFAULT '' NOT NULL,
	"location_bucket" varchar(32) NOT NULL,
	"user_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "market_buckets_company_id_level_location_bucket_pk" PRIMARY KEY("company_id","level","location_bucket")
);
--> statement-breakpoint
CREATE TABLE "oauth_states" (
	"state" varchar(64) PRIMARY KEY NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"code_verifier" varchar(128) NOT NULL,
	"history_months" smallint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_sub" varchar(255) PRIMARY KEY NOT NULL,
	"level" varchar(32),
	"current_pay_gbp" numeric(14, 2),
	"floor_gbp" numeric(14, 2),
	"target_locations" text[] DEFAULT '{}'::text[] NOT NULL,
	"stack" text[] DEFAULT '{}'::text[] NOT NULL,
	"probe_template" text DEFAULT 'Hi {recruiter_first_name},

Before I spend time on {role_title} at {company}, could you put the basics in writing?

- the pay band at the level you have in mind: base, bonus and equity
- the level and who the role reports to
- location and the remote or office policy
- the team and what it owns

Thanks,
{user_first_name}' NOT NULL,
	"digest_enabled" boolean DEFAULT true NOT NULL,
	"privacy_accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recruiter_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"gmail_thread_id" varchar(32),
	"subject" text NOT NULL,
	"recruiter_name" text NOT NULL,
	"recruiter_email" varchar(320) NOT NULL,
	"recruiter_kind" varchar(8) NOT NULL,
	"company_name" text,
	"company_id" integer,
	"role_title" text,
	"level" varchar(32),
	"location" text,
	"location_bucket" varchar(32),
	"remote_policy" varchar(8),
	"stack" text[] DEFAULT '{}'::text[] NOT NULL,
	"stated_pay" jsonb,
	"summary" text,
	"state" varchar(8) NOT NULL,
	"origin" varchar(8) NOT NULL,
	"last_recruiter_message_at" timestamp with time zone NOT NULL,
	"extract_status" varchar(16) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"company_id" integer NOT NULL,
	"job_source_id" integer NOT NULL,
	"external_id" varchar(200) NOT NULL,
	"title" text NOT NULL,
	"location" text NOT NULL,
	"location_bucket" varchar(32),
	"remote_policy" varchar(8),
	"level" varchar(32) NOT NULL,
	"posted_at" timestamp with time zone,
	"apply_url" text NOT NULL,
	"description" text,
	"pay_min" numeric(14, 2),
	"pay_max" numeric(14, 2),
	"pay_currency" char(3),
	"dedup_key" char(16) NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seen_messages" (
	"mailbox_id" uuid NOT NULL,
	"message_key" varchar(512) NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seen_messages_mailbox_id_message_key_pk" PRIMARY KEY("mailbox_id","message_key")
);
--> statement-breakpoint
CREATE TABLE "thread_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"direction" varchar(3) NOT NULL,
	"rfc822_message_id" varchar(512) NOT NULL,
	"in_reply_to" text,
	"references" text,
	"from_addr" text NOT NULL,
	"from_name" text NOT NULL,
	"to_addrs" text NOT NULL,
	"subject" text NOT NULL,
	"body_text" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comp_point_sightings" ADD CONSTRAINT "comp_point_sightings_comp_point_id_comp_points_id_fk" FOREIGN KEY ("comp_point_id") REFERENCES "public"."comp_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comp_points" ADD CONSTRAINT "comp_points_job_source_id_job_sources_id_fk" FOREIGN KEY ("job_source_id") REFERENCES "public"."job_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comp_points" ADD CONSTRAINT "comp_points_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_research" ADD CONSTRAINT "company_research_thread_id_recruiter_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."recruiter_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_thread_id_recruiter_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."recruiter_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_reply_to_message_id_thread_messages_id_fk" FOREIGN KEY ("reply_to_message_id") REFERENCES "public"."thread_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_source_runs" ADD CONSTRAINT "job_source_runs_job_source_id_job_sources_id_fk" FOREIGN KEY ("job_source_id") REFERENCES "public"."job_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_buckets" ADD CONSTRAINT "market_buckets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recruiter_threads" ADD CONSTRAINT "recruiter_threads_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recruiter_threads" ADD CONSTRAINT "recruiter_threads_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_job_source_id_job_sources_id_fk" FOREIGN KEY ("job_source_id") REFERENCES "public"."job_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seen_messages" ADD CONSTRAINT "seen_messages_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_messages" ADD CONSTRAINT "thread_messages_thread_id_recruiter_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."recruiter_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comp_point_sightings_user_sub_idx" ON "comp_point_sightings" USING btree ("user_sub");--> statement-breakpoint
CREATE UNIQUE INDEX "comp_points_dedupe_key" ON "comp_points" USING btree ("dedupe_key") WHERE "comp_points"."dedupe_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "comp_points_source_external_key" ON "comp_points" USING btree ("job_source_id","external_key") WHERE "comp_points"."external_key" is not null;--> statement-breakpoint
CREATE INDEX "comp_points_bucket_idx" ON "comp_points" USING btree ("company_id","level","location_bucket");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_ats_key" ON "companies" USING btree ("ats_type","ats_id") WHERE "companies"."ats_type" is not null and "companies"."ats_id" is not null;--> statement-breakpoint
CREATE INDEX "company_research_user_company_created_idx" ON "company_research" USING btree ("user_sub","company_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_one_open_per_thread" ON "drafts" USING btree ("thread_id") WHERE "drafts"."state" in ('waiting', 'sending', 'failed');--> statement-breakpoint
CREATE INDEX "drafts_user_sub_state_idx" ON "drafts" USING btree ("user_sub","state");--> statement-breakpoint
CREATE INDEX "job_source_runs_source_started_idx" ON "job_source_runs" USING btree ("job_source_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "llm_usage_at_idx" ON "llm_usage" USING btree ("at");--> statement-breakpoint
CREATE INDEX "llm_usage_user_sub_at_idx" ON "llm_usage" USING btree ("user_sub","at");--> statement-breakpoint
CREATE UNIQUE INDEX "mailboxes_user_sub_address_key" ON "mailboxes" USING btree ("user_sub","address");--> statement-breakpoint
CREATE INDEX "mailboxes_status_idx" ON "mailboxes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "recruiter_threads_user_state_last_idx" ON "recruiter_threads" USING btree ("user_sub","state","last_recruiter_message_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "recruiter_threads_mailbox_gmail_thread_idx" ON "recruiter_threads" USING btree ("mailbox_id","gmail_thread_id");--> statement-breakpoint
CREATE INDEX "recruiter_threads_user_recruiter_email_idx" ON "recruiter_threads" USING btree ("user_sub","recruiter_email");--> statement-breakpoint
CREATE UNIQUE INDEX "roles_source_external_key" ON "roles" USING btree ("job_source_id","external_id");--> statement-breakpoint
CREATE INDEX "roles_dedup_key_idx" ON "roles" USING btree ("dedup_key");--> statement-breakpoint
CREATE INDEX "roles_first_seen_idx" ON "roles" USING btree ("first_seen_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "roles_location_level_idx" ON "roles" USING btree ("location_bucket","level");--> statement-breakpoint
CREATE INDEX "roles_company_idx" ON "roles" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "thread_messages_thread_message_key" ON "thread_messages" USING btree ("thread_id","rfc822_message_id");