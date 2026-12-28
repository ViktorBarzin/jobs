/**
 * Worker handler types. Each feature unit exports one factory returning a
 * handler for each of its queues; the registry (registry.server.ts) merges
 * them and the type checker proves every queue has exactly one handler.
 */
import type { WorkerDeps } from "../seams";
import type { Payload, QueueName } from "./queues.server";

export interface JobContext {
	jobId: string;
	/** Aborted when pg-boss expires the job or the worker stops. */
	signal: AbortSignal;
}

export type JobHandler<Q extends QueueName> = (
	data: Payload<Q>,
	deps: WorkerDeps,
	ctx: JobContext,
) => Promise<void>;

export type Handlers<Q extends QueueName> = { [K in Q]: JobHandler<K> };

/** src/server/mail */
export type MailQueue = "mailbox.poll-all" | "mailbox.poll" | "history.scan";
/** src/server/drafts */
export type DraftsQueue =
	| "thread.process"
	| "thread.draft"
	| "draft.send"
	| "draft.reconcile";
/** src/server/research */
export type ResearchQueue = "research.run";
/** src/server/digest */
export type DigestQueue = "digest.run" | "digest.send";
/** src/server/sources */
export type SourcesQueue =
	| "collect.ats"
	| "collect.hn"
	| "collect.linkedin_guest"
	| "collect.levels_fyi"
	| "collect.uk_surveys"
	| "cdio.notification"
	| "fx.refresh";
/** src/server/jobs (foundation) */
export type MaintenanceQueue = "maintenance.sweep";
/** src/server/places */
export type PlacesQueue = "roles.match-places";
/** src/server/drafts/auto-probe.server.ts (spec 002) */
export type AutoProbeQueue = "draft.auto-probe";
/** src/server/interview (spec 002) */
export type InterviewQueue = "interview.round";
/** src/server/agent (spec 003) */
export type ApiKeyQueue = "apikey.notice";
