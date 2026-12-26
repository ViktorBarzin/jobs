-- The 7 canonical levels (src/lib/levels.ts, legacy level_mapper.py) and the
-- 10 Job Sources with what they produce and their schedule (contracts/jobs.md).
-- `changedetection` is fed by its webhook and `recruiter_mail` is the origin of
-- User Comp Points, so neither has a cron.
INSERT INTO "levels" ("slug", "display_name", "rank") VALUES
	('entry', 'Entry', 10),
	('mid', 'Mid', 30),
	('senior', 'Senior', 50),
	('staff', 'Staff', 70),
	('senior_staff', 'Senior Staff', 80),
	('principal', 'Principal', 90),
	('distinguished', 'Distinguished', 100)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "job_sources" ("slug", "produces", "enabled", "cron") VALUES
	('greenhouse', 'roles', true, '0 4 * * *'),
	('lever', 'roles', true, '0 4 * * *'),
	('ashby', 'roles', true, '0 4 * * *'),
	('hn', 'roles', true, '30 4 * * *'),
	('linkedin_guest', 'roles', true, '0 5 * * 0'),
	('changedetection', 'roles', true, NULL),
	('levels_fyi', 'comp_points', true, '30 5 * * 0'),
	('uk_robert_walters', 'comp_points', true, '0 6 1 * *'),
	('uk_hays', 'comp_points', true, '0 6 1 * *'),
	('recruiter_mail', 'comp_points', true, NULL)
ON CONFLICT ("slug") DO NOTHING;
