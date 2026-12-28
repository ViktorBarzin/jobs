-- draft.template-upgrade: a saved Probe Reply template that is word for word
-- the previous default becomes the new default (src/lib/probe-template.ts,
-- PREVIOUS_DEFAULT_PROBE_TEMPLATE and DEFAULT_PROBE_TEMPLATE); an edited
-- template stays as written.
UPDATE "profiles"
SET "probe_template" = $template$Hi {recruiter_first_name},

Thank you for getting in touch about {role_title} at {company}. I am happy in my current role, but open to the right opportunity. To see whether this is a good match on both sides, could you share a few details?

{topics}

Kind regards,
{user_first_name}$template$,
	"updated_at" = now()
WHERE "probe_template" = $template$Hi {recruiter_first_name},

Before I spend time on {role_title} at {company}, could you put the basics in writing?

- the pay band at the level you have in mind: base, bonus and equity
- the level and who the role reports to
- location and the remote or office policy
- the team and what it owns

Thanks,
{user_first_name}$template$;
