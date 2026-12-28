/**
 * Every pg-boss schedule (contracts/jobs.md, "Schedules"), set at worker
 * start. pg-boss keeps them in its schema, so they survive restarts and run
 * once across workers. A schedule with `atStart` also runs once when a
 * worker starts, so its work does not wait for the first cron tick after a
 * deploy.
 */
import type { QueueName } from "./queues.server";

export interface ScheduleDef {
	queue: QueueName;
	cron: string;
	tz: "UTC" | "Europe/London";
	/** Also sent once at worker start; for a job that ends at once when it has nothing to do. */
	atStart?: true;
}

export const SCHEDULES: readonly ScheduleDef[] = [
	{ queue: "mailbox.poll-all", cron: "*/5 * * * *", tz: "UTC" },
	{ queue: "draft.reconcile", cron: "*/10 * * * *", tz: "UTC" },
	{ queue: "digest.run", cron: "0 7 * * *", tz: "Europe/London" },
	{ queue: "fx.refresh", cron: "30 3 * * *", tz: "UTC" },
	{ queue: "collect.ats", cron: "0 4 * * *", tz: "UTC" },
	{ queue: "collect.hn", cron: "30 4 * * *", tz: "UTC" },
	{ queue: "collect.linkedin_guest", cron: "0 5 * * 0", tz: "UTC" },
	{ queue: "collect.levels_fyi", cron: "30 5 * * 0", tz: "UTC" },
	{ queue: "collect.uk_surveys", cron: "0 6 1 * *", tz: "UTC" },
	{ queue: "maintenance.sweep", cron: "15 3 * * *", tz: "UTC" },
	// After a migration sets `place_ids` to null, Roles lists are empty until it runs.
	{
		queue: "roles.match-places",
		cron: "*/10 * * * *",
		tz: "UTC",
		atStart: true,
	},
];
