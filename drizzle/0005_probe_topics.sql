ALTER TABLE "profiles" ALTER COLUMN "probe_template" SET DEFAULT 'Hi {recruiter_first_name},

Thank you for getting in touch about {role_title} at {company}. I am happy in my current role, but open to the right opportunity. To see whether this is a good match on both sides, could you share a few details?

{topics}

Kind regards,
{user_first_name}';--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "probe_topics" jsonb DEFAULT '{"ticked":["pay_band","level","location"],"own":[]}'::jsonb NOT NULL;