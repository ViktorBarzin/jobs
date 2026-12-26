/**
 * TanStack Query keys, in one place (contracts/server-functions.md). Biome
 * has no TanStack Query lint, so a typo'd key would silently never
 * invalidate; build every key here. A User's own data publishes to their
 * `sub`; Roles and Market are shared and publish to `null`.
 */
export const meKeys = { all: ["me"] as const };
export const profileKeys = { all: ["profile"] as const };
export const llmKeyKeys = { all: ["llm-key"] as const };
export const mailboxKeys = { all: ["mailboxes"] as const };
export const inboxKeys = {
	all: ["inbox"] as const,
	thread: (id: string) => ["inbox", "thread", id] as const,
};
/** Shared: published to `null`. */
export const jobsKeys = { all: ["jobs"] as const };
/** Shared: published to `null`. */
export const marketKeys = { all: ["market"] as const };
export const researchKeys = {
	thread: (id: string) => ["research", id] as const,
};
export const adminKeys = { all: ["admin"] as const };
