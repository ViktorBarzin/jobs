/**
 * Every pg-boss queue (contracts/jobs.md) with its zod payload, policy,
 * singleton key, concurrency and expiry. `retryLimit` is 0 everywhere: a
 * failed run is retried by the next schedule or the next poll, never by
 * pg-boss, so no external call repeats inside one run (budget rule). An
 * invalid payload fails its job without a retry.
 */
import type { QueuePolicy } from "pg-boss";
import { z } from "zod";

const empty = z.object({}).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** What the User asked `thread.draft` for (`draft.on-request`): the Draft new mail gets, or a decline. */
export const draftRequestKind = z.enum(["reply", "decline"]);

const PAYLOADS = {
	"mailbox.poll-all": empty,
	"mailbox.poll": z.object({ mailboxId: z.uuid() }),
	"thread.process": z.object({ threadId: z.uuid(), messageId: z.uuid() }),
	"thread.draft": z.object({ threadId: z.uuid(), kind: draftRequestKind }),
	"history.scan": z.object({ mailboxId: z.uuid() }),
	"draft.send": z.object({ draftId: z.uuid() }),
	"draft.reconcile": empty,
	"research.run": z.object({ researchId: z.uuid() }),
	"digest.run": empty,
	"digest.send": z.object({ userSub: z.string().min(1).max(255), day }),
	"collect.ats": empty,
	"collect.hn": empty,
	"collect.linkedin_guest": empty,
	"collect.levels_fyi": empty,
	"collect.uk_surveys": empty,
	"cdio.notification": z.object({
		watch: z.uuid(),
		url: z.url(),
		title: z.string().max(500).nullable(),
		diffAdded: z.string().max(256 * 1024),
	}),
	"fx.refresh": empty,
	"maintenance.sweep": empty,
	"roles.match-places": empty,
	"draft.auto-probe": z.object({ draftId: z.uuid() }),
	"interview.round": z.object({ interviewId: z.uuid() }),
	"apikey.notice": z.object({ apiKeyId: z.uuid() }),
} as const;

type Payloads = {
	[K in keyof typeof PAYLOADS]: z.infer<(typeof PAYLOADS)[K]>;
};
export type QueueName = keyof Payloads;
export type Payload<Q extends QueueName> = Payloads[Q];

const SCHEMAS: { [Q in QueueName]: z.ZodType<Payload<Q>> } = PAYLOADS;

export interface QueueDef<Q extends QueueName> {
	policy: QueuePolicy;
	/** pg-boss `singletonKey` for `exclusive` queues. */
	singletonKey?: (data: Payload<Q>) => string;
	/** pg-boss group id: jobs of one group run one at a time across all workers. */
	group?: (data: Payload<Q>) => string;
	localConcurrency: number;
	/** How long one job may run before pg-boss fails it. */
	expireInSeconds: number;
}

const singleton = (expireInSeconds: number) => ({
	policy: "singleton" as const,
	localConcurrency: 1,
	expireInSeconds,
});

export const QUEUES: { [Q in QueueName]: QueueDef<Q> } = {
	/** Fans out `mailbox.poll` for each connected mailbox of a User with an LLM Key or the Admin. */
	"mailbox.poll-all": singleton(10 * MINUTE),
	"mailbox.poll": {
		policy: "exclusive",
		singletonKey: (d) => d.mailboxId,
		localConcurrency: 4,
		// Classify and extract on the house model take about 2 minutes a call.
		expireInSeconds: 1 * HOUR,
	},
	/**
	 * Keyed per message, so a second message of a thread queues behind the
	 * first instead of being dropped; grouped per thread, so one thread's
	 * messages are processed one at a time.
	 */
	"thread.process": {
		policy: "exclusive",
		singletonKey: (d) => `${d.threadId}:${d.messageId}`,
		group: (d) => d.threadId,
		localConcurrency: 4,
		expireInSeconds: 30 * MINUTE,
	},
	/**
	 * Keyed per thread, so a double tap makes one job; the drafts' unique
	 * open Draft per thread stops a second Draft beside `thread.process`.
	 */
	"thread.draft": {
		policy: "exclusive",
		singletonKey: (d) => d.threadId,
		localConcurrency: 2,
		expireInSeconds: 30 * MINUTE,
	},
	/** Resumes from `history_cursor`, so an expired run loses one page at most. */
	"history.scan": {
		policy: "exclusive",
		singletonKey: (d) => d.mailboxId,
		localConcurrency: 1,
		expireInSeconds: 12 * HOUR,
	},
	"draft.send": {
		policy: "exclusive",
		singletonKey: (d) => d.draftId,
		localConcurrency: 2,
		expireInSeconds: 5 * MINUTE,
	},
	"draft.reconcile": singleton(10 * MINUTE),
	"research.run": {
		policy: "exclusive",
		singletonKey: (d) => d.researchId,
		localConcurrency: 2,
		expireInSeconds: 30 * MINUTE,
	},
	/** Fans out `digest.send` per User with the Digest on. */
	"digest.run": singleton(10 * MINUTE),
	"digest.send": {
		policy: "exclusive",
		singletonKey: (d) => `${d.userSub}:${d.day}`,
		localConcurrency: 2,
		expireInSeconds: 5 * MINUTE,
	},
	"collect.ats": singleton(2 * HOUR),
	"collect.hn": singleton(1 * HOUR),
	"collect.linkedin_guest": singleton(1 * HOUR),
	/** 38 companies x 6 families, 3 s apart: about 12 minutes when unblocked. */
	"collect.levels_fyi": singleton(2 * HOUR),
	"collect.uk_surveys": singleton(1 * HOUR),
	"cdio.notification": {
		policy: "standard",
		localConcurrency: 1,
		expireInSeconds: 10 * MINUTE,
	},
	"fx.refresh": singleton(10 * MINUTE),
	"maintenance.sweep": singleton(10 * MINUTE),
	/** About 26,000 Roles after migration 0009, 1,000 an UPDATE: under a minute. */
	"roles.match-places": singleton(30 * MINUTE),
	/**
	 * Sent by `thread.process` with `startAfter: auto_send_at`, up to about
	 * 62 hours out (Fri 18:30 to Mon 08:00). pg-boss keeps a `created` job
	 * for its queue's retention counted from `startAfter`, 14 days by
	 * default, so the wait needs no retention setting.
	 */
	"draft.auto-probe": {
		policy: "exclusive",
		singletonKey: (d) => d.draftId,
		localConcurrency: 2,
		expireInSeconds: 5 * MINUTE,
	},
	/** One LLM call per round; about 2 minutes on the house model. */
	"interview.round": {
		policy: "exclusive",
		singletonKey: (d) => d.interviewId,
		localConcurrency: 2,
		expireInSeconds: 30 * MINUTE,
	},
	/** The mail about a new API Key, one attempt (`apikey.creation-mail`). */
	"apikey.notice": {
		policy: "exclusive",
		singletonKey: (d) => d.apiKeyId,
		localConcurrency: 1,
		expireInSeconds: 5 * MINUTE,
	},
};

export const QUEUE_NAMES = Object.keys(QUEUES) as QueueName[];

/** The `collect.*` queues, one per Job Source schedule. */
export type CollectQueue = Extract<QueueName, `collect.${string}`>;

/** pg-boss send options for one job of `name`: its singleton key and group, no retries. */
export function jobOptions<Q extends QueueName>(
	name: Q,
	data: Payload<Q>,
): { singletonKey?: string; group?: { id: string }; retryLimit: 0 } {
	const def: QueueDef<Q> = QUEUES[name];
	const key = def.singletonKey?.(data);
	const group = def.group?.(data);
	return {
		...(key === undefined ? {} : { singletonKey: key }),
		...(group === undefined ? {} : { group: { id: group } }),
		retryLimit: 0,
	};
}

/** The payload, parsed; throws InvalidPayload (no retry) when it does not match. */
export function parsePayload<Q extends QueueName>(
	name: Q,
	data: unknown,
): Payload<Q> {
	const schema: z.ZodType<Payload<Q>> = SCHEMAS[name];
	const parsed = schema.safeParse(data ?? {});
	if (!parsed.success)
		throw new InvalidPayload(name, z.prettifyError(parsed.error));
	return parsed.data;
}

export class InvalidPayload extends Error {
	constructor(queue: string, detail: string) {
		super(`invalid payload for ${queue}: ${detail}`);
		this.name = "InvalidPayload";
	}
}

export function queueSettings(name: QueueName): {
	policy: QueuePolicy;
	retryLimit: 0;
	expireInSeconds: number;
} {
	const def = QUEUES[name];
	return {
		policy: def.policy,
		retryLimit: 0,
		expireInSeconds: def.expireInSeconds,
	};
}
