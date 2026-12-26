/**
 * The default Probe Reply template (contracts/llm.md) and the four topics a
 * template must ask about (`draft.probe-template`). A template missing a
 * topic is saved with a warning, not refused. Client-safe.
 */
export const DEFAULT_PROBE_TEMPLATE = `Hi {recruiter_first_name},

Before I spend time on {role_title} at {company}, could you put the basics in writing?

- the pay band at the level you have in mind: base, bonus and equity
- the level and who the role reports to
- location and the remote or office policy
- the team and what it owns

Thanks,
{user_first_name}`;

/** The placeholders a template may use, with their neutral fallbacks. */
export const PROBE_PLACEHOLDERS = {
	recruiter_first_name: "there",
	company: "the company",
	role_title: "the role",
	user_first_name: "",
} as const;

export interface ProbeTopic {
	id: "band" | "level" | "location" | "team";
	label: string;
	/** Matches a template that asks about the topic. */
	pattern: RegExp;
}

export const PROBE_REQUIRED_TOPICS: readonly ProbeTopic[] = [
	{
		id: "band",
		label: "the pay band",
		pattern: /\b(band|pay|salary|compensation|comp|package)\b/i,
	},
	{ id: "level", label: "the level", pattern: /\b(level|seniority)\b/i },
	{
		id: "location",
		label: "location and remote policy",
		pattern: /\b(location|remote|office|hybrid|on-?site)\b/i,
	},
	{ id: "team", label: "the team", pattern: /\bteam\b/i },
];

/** The topics a template does not ask about; empty when it asks about all four. */
export function missingProbeTopics(template: string): ProbeTopic[] {
	return PROBE_REQUIRED_TOPICS.filter((topic) => !topic.pattern.test(template));
}
