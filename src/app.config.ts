/**
 * This app's names. Client-safe constants only: no secrets, nothing read from
 * the environment. `bun run rename <slug> "<Display Name>"` rewrites them.
 */
export const app = {
	slug: "job-hunter-web",
	displayName: "Job Hunter",
	/** Authentik groups (the Terraform app module creates them). */
	usersGroup: "Job Hunter Users",
	adminsGroup: "Job Hunter Admins",
	agentsGroup: "Job Hunter Agents",
	/** The Postgres NOTIFY channel for realtime events. */
	realtimeChannel: "job_hunter_web_events",
	/** How often lists refetch while realtime is off (a connection budget of 1, e.g. Cloud's nano). */
	pollMs: 10_000,
	/**
	 * Telemetry (app-kit ADR-0002, infra ADR-0041): pageviews, replay and
	 * product events go to Rybbit, errors to GlitchTip. On by default for new
	 * apps; set `enabled: false` here, or TELEMETRY=off in the environment,
	 * to opt out.
	 */
	telemetry: {
		enabled: true,
		/** The Rybbit site the first-party apps share. */
		siteId: "1",
		/** The browser sends only from this domain and its subdomains. */
		productionHosts: ["viktorbarzin.me"],
	},
	/** migrationLockKey("job-hunter-web") from @viktorbarzin/pg. */
	migrationLockKey: -7110551011486115013n,
} as const;
