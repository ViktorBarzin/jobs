/**
 * The default Probe Reply template (contracts/llm.md) and the template
 * check (`draft.topics-placeholder`): a template without `{topics}` is saved
 * with a warning, not refused. Client-safe.
 */
export const DEFAULT_PROBE_TEMPLATE = `Hi {recruiter_first_name},

Thank you for getting in touch about {role_title} at {company}. I am happy in my current role, but open to the right opportunity. To see whether this is a good match on both sides, could you share a few details?

{topics}

Kind regards,
{user_first_name}`;

/**
 * The default before Probe Topics. Migration 0006 turns a saved template
 * that is word for word this into DEFAULT_PROBE_TEMPLATE
 * (`draft.template-upgrade`); its tests read it from here.
 */
export const PREVIOUS_DEFAULT_PROBE_TEMPLATE = `Hi {recruiter_first_name},

Before I spend time on {role_title} at {company}, could you put the basics in writing?

- the pay band at the level you have in mind: base, bonus and equity
- the level and who the role reports to
- location and the remote or office policy
- the team and what it owns

Thanks,
{user_first_name}`;

/** The placeholders a template may use, with their neutral fallbacks. `{topics}` is the User's Probe Topics. */
export const PROBE_PLACEHOLDERS = {
	recruiter_first_name: "there",
	company: "the company",
	role_title: "the role",
	user_first_name: "",
} as const;

/** The placeholder the Probe Topics bullets replace. */
export const TOPICS_PLACEHOLDER = "{topics}";

/** Something a saved template lacks: a warning on save, never a refusal. */
export interface TemplateGap {
	id: "topics";
	label: string;
}

export const TEMPLATE_GAPS: readonly TemplateGap[] = [
	{
		id: "topics",
		label: `your Probe Topics: add ${TOPICS_PLACEHOLDER} where the list goes`,
	},
];

/** What the template lacks; empty when it has `{topics}`. */
export function templateGaps(template: string): TemplateGap[] {
	return template.includes(TOPICS_PLACEHOLDER) ? [] : [...TEMPLATE_GAPS];
}
