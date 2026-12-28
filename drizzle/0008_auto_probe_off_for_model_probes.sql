-- autoprobe.model-text (spec 002): the release that makes Probe Replies
-- model-written switches Auto Probe off for every User, as autoProbeOff in
-- src/server/profile/brief.server.ts does for one: the switch, its switch-on
-- time, and the schedule of every waiting Draft. Each User switches it on
-- again knowing it sends the model's text.
UPDATE "profiles"
SET "auto_probe_enabled" = false,
	"auto_probe_enabled_at" = NULL,
	"updated_at" = now()
WHERE "auto_probe_enabled" OR "auto_probe_enabled_at" IS NOT NULL;
--> statement-breakpoint
UPDATE "drafts"
SET "auto_send_at" = NULL
WHERE "state" = 'waiting' AND "auto_send_at" IS NOT NULL;
