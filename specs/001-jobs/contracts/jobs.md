# Contract: pg-boss jobs and schedules

One worker process (`entrypoints/worker.js`, research R11). Queues are made at start with `createQueue`, schedules with `boss.schedule(name, cron, data, { tz })`; a schedule marked to run at start (`atStart`) is also sent once then. Each handler validates its payload with zod; an invalid payload fails without retry. `retryLimit` is 0 unless stated: the next schedule retries, so no external call repeats inside one run.

## Schedules

| Queue | Cron | tz | Fans out to | Requirement IDs |
|---|---|---|---|---|
| `mailbox.poll-all` | `*/5 * * * *` | UTC | `mailbox.poll` per `connected` mailbox whose User has an LLM Key or is the Admin | mailbox.poll, llm.no-key-no-mail |
| `draft.reconcile` | `*/10 * * * *` | UTC | itself: Drafts in `sending` over 10 minutes; `waiting` Drafts whose Auto Probe job was lost (spec 002) | draft.send-in-thread |
| `digest.run` | `0 7 * * *` | Europe/London | `digest.send` per User with `digest_enabled` | digest.* |
| `fx.refresh` | `30 3 * * *` | UTC | itself | market.fx-gbp |
| `collect.ats` | `0 4 * * *` | UTC | itself (Greenhouse, Lever, Ashby) | jobs.sources |
| `collect.hn` | `30 4 * * *` | UTC | itself | jobs.sources |
| `collect.linkedin_guest` | `0 5 * * 0` | UTC | itself | jobs.sources |
| `collect.levels_fyi` | `30 5 * * 0` | UTC | itself | jobs.sources, market.pooled-buckets |
| `collect.uk_surveys` | `0 6 1 * *` | UTC | itself | jobs.sources, market.pooled-buckets |
| `maintenance.sweep` | `15 3 * * *` | UTC | itself: delete expired `oauth_states`, prune `llm_usage` over 90 days | none |
| `roles.match-places` | `*/10 * * * *`, and once at worker start | UTC | itself | jobs.place-match |

`job_sources.enabled = false` ends a `collect.*` run at once with status `skipped`.

## Queues

| Queue | Policy, key | Payload | What it does |
|---|---|---|---|
| `mailbox.poll` | `exclusive`, `mailboxId` | `{ mailboxId }` | Reads mail since the stored position (R1, R2): prefilter, batched classify; a recruiter message goes into its Recruiter Thread and sends `thread.process`; every message gets a `seen_messages` row. The first LLM error of class `auth`, `payment` or `rate_limit` stops the User's run and goes to `llm_keys.last_error*` (`llm.stop-on-auth-error`); undecided messages wait for the next poll. A login failure sets the mailbox to `error`. |
| `thread.process` | `exclusive`, `threadId:messageId`, group `threadId` | `{ threadId, messageId }` | Extracts fields (contracts/llm.md), updates the thread, records Comp Points from stated pay (R9). Makes a Draft unless the message is older than `drafts_not_before` or 14 days, or a Draft is open: a Probe Reply while the thread has no reply from the User (no `out` message, which includes replies brought in by the legacy import), else a Follow-up Reply by the Follow-up order (below). The model writes the Probe Reply from the message, the User's first name, `probe_template`, `probe_topics` and `brief` (contracts/llm.md, "Probe Reply"); refused or failed, the filled template is the Draft. `drafts.source` records which. |
| `thread.draft` | `exclusive`, `threadId` | `{ threadId, kind: "reply" \| "decline" }` | The User asked for a Draft (`draft.on-request`). Stops if a Draft is open. `reply` picks the kind as `thread.process` does, from the thread's last recruiter message, with no age limit; `decline` writes the decline Follow-up. The Draft waits for Approval with no `auto_send_at`. The thread becomes `waiting`. Publishes `inboxKeys.all`. |
| `history.scan` | `exclusive`, `mailboxId` | `{ mailboxId }` | Pages mail since `now - history_months`, newest first, saving `history_cursor` per page. Same steps as `mailbox.poll`. Threads whose last recruiter message is older than 14 days or `drafts_not_before` get state `history` and no Draft (`history.drafts-recent-only`); all get Comp Points (`history.comp-points-only`). |
| `draft.send` | `exclusive`, `draftId`, `retryLimit: 0` | `{ draftId }` | Only if `state = 'sending'`. MIME with `Message-ID = outgoing_message_id`, `In-Reply-To`, `References`, `Subject: Re: <subject>`, `From` = mailbox address. Gmail: `users.messages.send` with `threadId`. IMAP: SMTP, then append to `\Sent` unless the host is Gmail's. Success: `sent`, an `out` row in `thread_messages`, thread `replied`. Refusal: `failed` with `send_error`. Publishes `inboxKeys.all`. |
| `draft.reconcile` | `singleton` | `{}` | Drafts in `sending` with `sending_at` over 10 minutes: Sent searched for `outgoing_message_id`; found → `sent`, else `failed` with "send not confirmed". Never sends a `sending` Draft. Also runs `runAutoProbe` (spec 002 contracts/auto-probe.md) for `waiting` Drafts with `auto_send_at` over 5 minutes past. |
| `research.run` | `exclusive`, `researchId` | `{ researchId }` | One LLM call (contracts/llm.md) with company, role, the app's Market Bucket and Role count for that company. Writes `report`, `state = done`. |
| `digest.send` | `exclusive`, `${userSub}:${day}` | `{ userSub, day }` | Inserts `digest_sends` first (conflict: stop). Lists Drafts in `waiting` or `failed`, up to 10 Roles first seen since the last Digest that pass the User's Roles filter, and mailboxes newly in `error` with `disconnect_noted_at` null. Both lists empty: delete the row, stop (`digest.skip-empty`). Else send by SMTP (R10), set `disconnect_noted_at`. |
| `collect.ats` | `singleton` | `{}` | One GET per company with `ats_type` (8 in flight). 404 sets `board_status = not_found`; 429 or 5xx ends that board. Upserts Roles on `(job_source_id, external_id)` with `place_ids` matched from the location (`jobs.place-match`; every `collect.*` and `cdio.notification` Role write does this), sets `last_seen_at`, writes `job_source_runs`, publishes `jobsKeys.all` to `null`. |
| `collect.hn` | `singleton` | `{}` | Two kinds of GET (R7). Upserts Roles; creates companies by slug. |
| `collect.linkedin_guest` | `singleton` | `{}` | 4 search terms, first page each; first non-200 stops it with status `blocked`. |
| `collect.levels_fyi` | `singleton` | `{}` | 38 board companies × 6 families, 3 s apart; first non-200 stops it with `blocked`. Upserts Job Source Comp Points on `(job_source_id, external_key)`, publishes `marketKeys.all`. |
| `collect.uk_surveys` | `singleton` | `{}` | One GET per survey PDF; skips parsing when the sha256 matches the last run. |
| `cdio.notification` | `standard` | `{ watch, url, title, diffAdded }` | Lines to Roles under source `changedetection` (R7). |
| `fx.refresh` | `singleton` | `{}` | One Frankfurter GET per missing day since the newest stored date (normally 1). |
| `roles.match-places` | `singleton`, expires in 30 minutes | `{}` | Matches every Role whose `place_ids` is null to its Places (`jobs.place-match`, data-model.md "Place matching"), 1,000 to an UPDATE, until none is left; publishes `jobsKeys.all` to `null` when it matched any. No outside call. After migration 0009 the first run matches every Role (about 26,000); a later migration that sets `place_ids` back to null rematches after a matcher change. |

## Follow-up order, in code (`draft.followup-order`)

`writeDraft` in `src/server/drafts/draft-rule.server.ts`, shared by `thread.process` and `thread.draft`. The pay is the thread's stated pay after the answer (`recruiter_threads.stated_pay`, merged part by part: a stated base, bonus, equity or total replaces only that part and the parts stated before are kept; a total stated before is dropped when the answer states parts but no total and the merged parts add up to at least that total, since the parts are the later offer, unless the parts stated with that total already reached it, since it then caps them and a restated part or one added under the cap keeps it, but a raise that puts the merged parts' least (each part's min, else its max) above it drops it, since the cap moved; pay in another currency replaces it all). "Sent before" is the `variant` of the thread's Drafts in state `sent`.

1. `top` = the stated `total_max` (else `total_min`); with no total, the sum of the stated `max` (else `min`) of base, bonus and equity. A stated total wins over the parts next to it, since part ranges' maxes are often not paid together. Convert to GBP at today's rate.
2. The first that applies:
   1. No amount → `ask_band`.
   2. No total, bonus or equity not stated, no `ask_package` sent before → `ask_package`.
   3. `top < floor_gbp`, no `ask_flex` sent before → `ask_flex`.
   4. `top < floor_gbp` → `decline`.
   5. Else, also with no Floor or a `top` not convertible to GBP → `call`.
3. `ask_package` and `call` chase the Probe Topics (`draft.chase-topics`) when no `ask_package` or `call` was sent before.

The LLM gets only the variant name and, when it chases, the Probe Topic lines; never the Floor, current pay or `top`. The Probe Reply's request carries only the User's first name, template, Probe Topics and Brief and the recruiter's message (`draft.probe-model-written`). Waiting Drafts written before this order are not rewritten.

## Worker settings

- `new PgBoss({ host, port, user, database, password: () => readPasswordFile(...), max: 1, schema: "pgboss", application_name: "jobs-worker" })`, as Basket's `bossOptions`.
- Drizzle pool `JOB_POOL_MAX - 1` = 2.
- `localConcurrency`: `mailbox.poll` 4, `thread.process` 4 with `groupConcurrency: 1`, `history.scan` 1, `draft.send` 2, `collect.*` 1, `digest.send` 2.
- House model calls share one in-process semaphore of size 1 (R4).
- SIGTERM: `boss.stop({ graceful: true, timeout: 60_000 })`, then close the pool; `termination_grace_period_seconds = 75`.
