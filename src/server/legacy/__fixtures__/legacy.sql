-- Hand-made stand-in for the cut-over dump of the staging schemas
-- (research R8): job-hunter's companies, roles, levels, comp_points and
-- fx_rates, and recruiter-responder's contacts, threads, messages and
-- triage_logs, with the column shapes of their Alembic migrations. Plain
-- INSERTs so it restores with psql or one simple-protocol query.
--
-- 3 companies, 5 Roles, the 7 levels, 10 FX rows, 5 levels.fyi rows across
-- 2 months (3 points after the collapse), 1 `self` row, 2 recruiter threads
-- and 1 non-recruiter thread.

CREATE SCHEMA job_hunter;
CREATE SCHEMA recruiter_responder;

CREATE TABLE job_hunter.companies (
	id integer PRIMARY KEY,
	slug character varying NOT NULL UNIQUE,
	display_name character varying NOT NULL,
	ats_type character varying,
	ats_id character varying,
	careers_url character varying,
	created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE job_hunter.roles (
	id integer PRIMARY KEY,
	company_id integer NOT NULL REFERENCES job_hunter.companies (id),
	external_id character varying NOT NULL,
	source character varying NOT NULL,
	title character varying NOT NULL,
	location character varying,
	remote_policy character varying,
	posted_at timestamp with time zone,
	raw_payload jsonb,
	parsed_base_gbp numeric(12, 2),
	parsed_bonus_gbp numeric(12, 2),
	parsed_equity_gbp numeric(12, 2),
	currency character varying(3),
	fx_snapshot_date date,
	salary_parse_confidence numeric(3, 2),
	apply_url character varying,
	description character varying,
	dedup_key character varying NOT NULL,
	fetched_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	primary_location character varying,
	inferred_level character varying,
	CONSTRAINT uq_roles_source_external_id UNIQUE (source, external_id)
);

CREATE TABLE job_hunter.fx_rates (
	date date NOT NULL,
	currency character varying(3) NOT NULL,
	gbp_rate numeric(18, 8) NOT NULL,
	PRIMARY KEY (date, currency)
);

CREATE TABLE job_hunter.levels (
	id integer PRIMARY KEY,
	company_id integer REFERENCES job_hunter.companies (id),
	slug character varying NOT NULL,
	display_name character varying NOT NULL,
	rank integer NOT NULL,
	created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT uq_levels_company_slug UNIQUE (company_id, slug)
);

CREATE TABLE job_hunter.comp_points (
	id integer PRIMARY KEY,
	source character varying NOT NULL,
	external_id character varying,
	dedup_hash character varying NOT NULL,
	company_id integer NOT NULL REFERENCES job_hunter.companies (id),
	level_id integer REFERENCES job_hunter.levels (id),
	location_bucket character varying NOT NULL,
	years_of_experience numeric(4, 1),
	base_gbp numeric(12, 2),
	bonus_gbp numeric(12, 2),
	rsu_annual_gbp numeric(12, 2),
	signon_gbp numeric(12, 2),
	total_gbp numeric(12, 2),
	currency character varying(3),
	fx_snapshot_date date,
	sample_size integer,
	confidence numeric(3, 2),
	raw_payload jsonb,
	source_url character varying,
	effective_date date,
	fetched_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT uq_comp_points_source_dedup UNIQUE (source, dedup_hash)
);

CREATE TABLE recruiter_responder.contacts (
	id integer PRIMARY KEY,
	email character varying NOT NULL UNIQUE,
	name character varying,
	company_slug character varying,
	company_display character varying,
	status character varying DEFAULT 'active' NOT NULL,
	first_seen_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	last_seen_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	notes text
);

CREATE TABLE recruiter_responder.threads (
	id integer PRIMARY KEY,
	contact_id integer NOT NULL REFERENCES recruiter_responder.contacts (id),
	root_message_id character varying NOT NULL UNIQUE,
	subject character varying,
	status character varying DEFAULT 'pending' NOT NULL,
	mailbox_source character varying NOT NULL,
	first_seen_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	last_activity_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE recruiter_responder.messages (
	id integer PRIMARY KEY,
	thread_id integer NOT NULL REFERENCES recruiter_responder.threads (id),
	direction character varying NOT NULL,
	message_id character varying NOT NULL UNIQUE,
	in_reply_to character varying,
	"references" text,
	from_addr character varying NOT NULL,
	from_name character varying,
	to_addrs text NOT NULL,
	subject character varying,
	body_text text,
	body_html text,
	raw_path character varying,
	received_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	sent_at timestamp with time zone,
	reply_to_addr character varying
);

CREATE TABLE recruiter_responder.triage_logs (
	id integer PRIMARY KEY,
	thread_id integer REFERENCES recruiter_responder.threads (id),
	message_id_ref character varying,
	model character varying NOT NULL,
	input_tokens integer,
	output_tokens integer,
	latency_ms integer,
	verdict jsonb NOT NULL,
	at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- job_hunter ---------------------------------------------------------------

INSERT INTO job_hunter.companies (id, slug, display_name, ats_type, ats_id, careers_url, created_at) VALUES
	(11, 'monzo', 'Monzo', NULL, NULL, NULL, '2026-04-19 10:00:00+00'),
	(12, 'wise', 'Wise', NULL, NULL, NULL, '2026-04-20 10:00:00+00'),
	(13, 'revolut', 'Revolut', NULL, NULL, NULL, '2026-04-21 10:00:00+00');

INSERT INTO job_hunter.roles (id, company_id, external_id, source, title, location, remote_policy, posted_at, raw_payload, parsed_base_gbp, currency, apply_url, description, dedup_key, fetched_at, primary_location, inferred_level) VALUES
	(101, 11, '4001', 'greenhouse', 'Senior Backend Engineer', 'London', 'hybrid', '2026-11-02 09:00:00+00', '{"id": 4001}', 95000.00, 'GBP', 'https://job-boards.greenhouse.io/monzo/jobs/4001', 'Build the ledger.', 'a1b2c3d4e5f60718', '2026-11-03 04:00:00+00', 'london', 'senior'),
	(102, 11, '4002', 'greenhouse', 'Platform Engineer', 'Remote, UK', 'remote', '2026-11-05 09:00:00+00', '{"id": 4002}', NULL, NULL, 'https://job-boards.greenhouse.io/monzo/jobs/4002', NULL, 'b1b2c3d4e5f60718', '2026-11-06 04:00:00+00', 'remote_uk', 'mid'),
	(103, 12, 'hn-48211', 'hn', 'Site Reliability Engineer', 'London', NULL, '2026-12-01 12:00:00+00', '{"by": "wise"}', NULL, NULL, 'https://news.ycombinator.com/item?id=48211', 'Wise | SRE | London', 'c1b2c3d4e5f60718', '2026-12-01 13:00:00+00', 'london', 'mid'),
	(104, 13, '9f1e2d3c4b5a6978', 'cdio', 'Lead Infrastructure Engineer', NULL, NULL, NULL, '{"watch_uuid": "x"}', NULL, NULL, 'https://www.revolut.com/careers', NULL, 'd1b2c3d4e5f60718', '2026-12-10 08:00:00+00', NULL, 'senior'),
	(105, 13, '3998877', 'linkedin_guest', 'Staff Software Engineer', 'London, England, United Kingdom', NULL, '2026-12-12 00:00:00+00', NULL, NULL, NULL, 'https://uk.linkedin.com/jobs/view/3998877', NULL, 'e1b2c3d4e5f60718', '2026-12-13 05:00:00+00', 'london', NULL);

INSERT INTO job_hunter.levels (id, company_id, slug, display_name, rank) VALUES
	(1, NULL, 'entry', 'Entry', 10),
	(2, NULL, 'mid', 'Mid', 30),
	(3, NULL, 'senior', 'Senior', 50),
	(4, NULL, 'staff', 'Staff', 70),
	(5, NULL, 'senior_staff', 'Senior Staff', 80),
	(6, NULL, 'principal', 'Principal', 90),
	(7, NULL, 'distinguished', 'Distinguished', 100);

INSERT INTO job_hunter.fx_rates (date, currency, gbp_rate) VALUES
	('2026-11-02', 'USD', 0.79120000),
	('2026-11-02', 'EUR', 0.86510000),
	('2026-11-03', 'USD', 0.79050000),
	('2026-11-03', 'EUR', 0.86440000),
	('2026-11-04', 'USD', 0.78990000),
	('2026-11-04', 'EUR', 0.86390000),
	('2026-11-05', 'USD', 0.79210000),
	('2026-11-05', 'EUR', 0.86600000),
	('2026-11-06', 'USD', 0.79300000),
	('2026-11-06', 'EUR', 0.86720000);

-- levels.fyi: Monzo L3 and L4 in October and November (the legacy hash held
-- the month, so one row per month), Wise L5 in November; plus Viktor's own
-- pay as `self`, which is not pooled.
INSERT INTO job_hunter.comp_points (id, source, external_id, dedup_hash, company_id, level_id, location_bucket, total_gbp, currency, fx_snapshot_date, confidence, raw_payload, source_url, effective_date, fetched_at) VALUES
	(201, 'levels_fyi', 'monzo:software-engineer:l3', 'h201', 11, 2, 'london', 80000.00, 'GBP', '2026-10-04', 0.70, '{"family": "software-engineer", "level_label": "L3", "currency": "GBP"}', 'https://www.levels.fyi/companies/monzo/salaries/software-engineer', '2026-10-04', '2026-10-04 05:30:00+00'),
	(202, 'levels_fyi', 'monzo:software-engineer:l3', 'h202', 11, 2, 'london', 82000.00, 'GBP', '2026-11-08', 0.70, '{"family": "software-engineer", "level_label": "L3", "currency": "GBP"}', 'https://www.levels.fyi/companies/monzo/salaries/software-engineer', '2026-11-08', '2026-11-08 05:30:00+00'),
	(203, 'levels_fyi', 'monzo:software-engineer:l4', 'h203', 11, 3, 'london', 110000.00, 'GBP', '2026-10-04', 0.70, '{"family": "software-engineer", "level_label": "L4", "currency": "GBP"}', 'https://www.levels.fyi/companies/monzo/salaries/software-engineer', '2026-10-04', '2026-10-04 05:30:00+00'),
	(204, 'levels_fyi', 'monzo:software-engineer:l4', 'h204', 11, 3, 'london', 115000.00, 'GBP', '2026-11-08', 0.70, '{"family": "software-engineer", "level_label": "L4", "currency": "GBP"}', 'https://www.levels.fyi/companies/monzo/salaries/software-engineer', '2026-11-08', '2026-11-08 05:30:00+00'),
	(205, 'levels_fyi', 'wise:software-engineer:l5', 'h205', 12, 4, 'london', 150000.00, 'GBP', '2026-11-08', 0.70, '{"family": "software-engineer", "level_label": "L5", "currency": "GBP"}', 'https://www.levels.fyi/companies/wise/salaries/software-engineer', '2026-11-08', '2026-11-08 05:30:00+00'),
	(206, 'self', NULL, 'h206', 12, 4, 'london', 175000.00, 'GBP', '2026-11-01', 1.00, '{"note": "my pay"}', NULL, '2026-11-01', '2026-11-01 09:00:00+00');

-- recruiter_responder -----------------------------------------------------

INSERT INTO recruiter_responder.contacts (id, email, name, company_slug, company_display) VALUES
	(1, 'Jane.Doe@Hays.example', 'Jane Doe', 'monzo', 'Monzo'),
	(2, 'sam@revolut.example', 'Sam Lee', 'revolut', 'Revolut'),
	(3, 'news@shop.example', NULL, NULL, NULL);

INSERT INTO recruiter_responder.threads (id, contact_id, root_message_id, subject, status, mailbox_source, first_seen_at, last_activity_at) VALUES
	(31, 1, 'legacy-1@hays.example', 'Senior Platform role at Monzo', 'sent', 'me', '2026-07-01 08:00:00+00', '2026-07-03 10:00:00+00'),
	(32, 2, 'legacy-2@revolut.example', 'Staff engineer, Revolut', 'pending', 'backtest:uid=42', '2026-05-10 09:00:00+00', '2026-05-10 09:00:00+00'),
	(33, 3, 'legacy-3@shop.example', 'Winter sale', 'not_recruiter', 'spam', '2026-08-01 07:00:00+00', '2026-08-01 07:00:00+00');

INSERT INTO recruiter_responder.messages (id, thread_id, direction, message_id, in_reply_to, "references", from_addr, from_name, to_addrs, subject, body_text, body_html, received_at, sent_at) VALUES
	(301, 31, 'in', 'legacy-1@hays.example', NULL, NULL, 'jane.doe@hays.example', 'Jane Doe', 'me@viktorbarzin.me', 'Senior Platform role at Monzo', 'Hi Viktor, I am hiring for a Senior Platform Engineer at Monzo, London, hybrid. Base 110-130k.', NULL, '2026-07-01 08:00:00+00', NULL),
	(302, 31, 'out', 'reply-1@viktorbarzin.me', 'legacy-1@hays.example', 'legacy-1@hays.example', 'me@viktorbarzin.me', 'Viktor Barzin', 'jane.doe@hays.example', 'Re: Senior Platform role at Monzo', 'Thanks Jane, what is the band and the team?', NULL, '2026-07-02 09:00:00+00', '2026-07-02 09:00:00+00'),
	(303, 31, 'in', 'legacy-1b@hays.example', 'reply-1@viktorbarzin.me', 'legacy-1@hays.example reply-1@viktorbarzin.me', 'jane.doe@hays.example', 'Jane Doe', 'me@viktorbarzin.me', 'Re: Senior Platform role at Monzo', 'The band is 120-140k base plus bonus. Team is Core Platform.', '<p>The band is 120-140k base plus bonus.</p>', '2026-07-03 10:00:00+00', NULL),
	(304, 32, 'in', 'legacy-2@revolut.example', NULL, NULL, 'sam@revolut.example', 'Sam Lee', 'vbarzin@gmail.com', 'Staff engineer, Revolut', E'Hello, we are looking for a Staff Engineer in our London office.\n--- mail_boundary ---\n<html><body><p>Hello, we are looking for a Staff Engineer in our London office.</p></body></html>', NULL, '2026-05-10 09:00:00+00', NULL),
	(305, 33, 'in', 'legacy-3@shop.example', NULL, NULL, 'news@shop.example', NULL, 'spam@viktorbarzin.me', 'Winter sale', 'Everything is 50% off.', NULL, '2026-08-01 07:00:00+00', NULL);

-- Thread 31 has an older and a newer recruiter verdict, then a non-recruiter
-- verdict on Viktor's own reply; the import takes the newest recruiter one.
INSERT INTO recruiter_responder.triage_logs (id, thread_id, message_id_ref, model, latency_ms, verdict, at) VALUES
	(401, 31, 'legacy-1@hays.example', 'qwen3-8b', 900, '{"is_recruiter": true, "confidence": 0.9, "recruiter_type": "agency", "recruiter_name": "Jane", "company": "Monzo", "role_title": "Platform Engineer", "role_seniority": "mid", "salary_hint": null, "location_hint": "London", "tech_stack": ["Go"], "one_line_summary": "Agency pitch for Monzo."}', '2026-07-01 08:01:00+00'),
	(402, 31, 'legacy-1b@hays.example', 'qwen3-8b', 950, '{"is_recruiter": true, "confidence": 0.95, "recruiter_type": "agency", "recruiter_name": "Jane Doe", "company": "Monzo", "role_title": "Senior Platform Engineer", "role_seniority": "senior", "salary_hint": "120-140k base plus bonus", "location_hint": "London, hybrid", "tech_stack": ["Go", "Kubernetes"], "one_line_summary": "Hays recruiting a Senior Platform Engineer for Monzo, 120-140k."}', '2026-07-03 10:01:00+00'),
	(403, 31, 'reply-1@viktorbarzin.me', 'prefilter', 0, '{"prefiltered": "self_domain", "is_recruiter": false}', '2026-07-03 11:00:00+00'),
	(404, 32, 'legacy-2@revolut.example', 'qwen3-8b', 800, '{"is_recruiter": true, "confidence": 0.8, "recruiter_type": "in-house", "recruiter_name": null, "company": "Revolut", "role_title": "Staff Engineer", "role_seniority": "staff", "salary_hint": null, "location_hint": null, "tech_stack": "Python, Kotlin", "one_line_summary": "Revolut in-house recruiter for a Staff Engineer."}', '2026-05-10 09:01:00+00'),
	(405, 33, 'legacy-3@shop.example', 'qwen3-8b', 700, '{"is_recruiter": false, "confidence": 0.99, "recruiter_type": null, "company": null, "one_line_summary": "Shop newsletter."}', '2026-08-01 07:01:00+00');
