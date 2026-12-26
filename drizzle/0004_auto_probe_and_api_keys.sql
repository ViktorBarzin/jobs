CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"name" varchar(100) NOT NULL,
	"kind" varchar(4) NOT NULL,
	"hash" char(64) NOT NULL,
	"hint" varchar(12) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "api_rate_counts" (
	"bucket" varchar(300) NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "api_rate_counts_bucket_minute_pk" PRIMARY KEY("bucket","minute")
);
--> statement-breakpoint
CREATE TABLE "setup_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_sub" varchar(255) NOT NULL,
	"state" varchar(10) NOT NULL,
	"rounds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposal" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "auto_send_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "sent_by" varchar(12);--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "brief" text;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "time_zone" varchar(64) DEFAULT 'Europe/London' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "auto_probe_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "auto_probe_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "auto_probe_daily_cap" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "recruiter_threads" ADD COLUMN "fit" varchar(8);--> statement-breakpoint
ALTER TABLE "recruiter_threads" ADD COLUMN "fit_reason" varchar(200);--> statement-breakpoint
CREATE INDEX "api_keys_user_sub_created_idx" ON "api_keys" USING btree ("user_sub","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "setup_interviews_one_open_per_user" ON "setup_interviews" USING btree ("user_sub") WHERE "setup_interviews"."state" in ('asking', 'thinking', 'proposed', 'failed');--> statement-breakpoint
CREATE INDEX "drafts_auto_due" ON "drafts" USING btree ("user_sub","auto_send_at") WHERE "drafts"."auto_send_at" is not null;