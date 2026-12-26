# Contract: pg-boss jobs and schedules

One worker process (`entrypoints/worker.js`, research R11). Queues are created at worker start with `createQueue`; schedules with `boss.schedule(name, cron, data, { tz })`. Payloads are validated with zod at the top of each handler; an invalid payload fails the job without a retry. Unless stated, `retryLimit` is 0: a failed run is retried by the next schedule, not by pg-boss, so no external call is repeated inside one run (budget rule).

## Schedules

| Queue | Cron | tz | Fans out to | Requirement IDs |
|---|---|---|---|---|
| `mailbox.poll-all` | `*/5 * * * *` | UTC | `mailbox.poll` for each `connected` mailbox whose User has an LLM Key or is the Admin | mailbox.poll, llm.no-key-no-mail |
| `draft.reconcile` | `*/10 * * * *` | UTC | itself: Drafts in `sending` for over 10 minutes | draft.send-in-thread |
| `digest.run` | `0 7 * * *` | Europe/London | `digest.send` per User with `digest_enabled` | digest.* |
| `fx.refresh` | `30 3 * * *` | UTC | itself | market.fx-gbp |
| `collect.ats` | `0 4 * * *` | UTC | itself (Greenhouse, Lever, Ashby boards) | jobs.sources |
| `collect.hn` | `30 4 * * *` | UTC | itself | jobs.sources |
| `collect.linkedin_guest` | `0 5 * * 0` | UTC | itself | jobs.sources |
| `collect.levels_fyi` | `30 5 * * 0` | UTC | itself | jobs.sources, market.pooled-buckets |
| `collect.uk_surveys` | `0 6 1 * *` | UTC | itself | jobs.sources, market.pooled-buckets |
| `maintenance.sweep` | `15 3 * * *` | UTC | itself: delete expired `oauth_states`, prune `llm_usage` over 90 days | none |

`job_sources.enabled = false` makes a `collect.*` run end at once with status `skipped`.

## Queues

| Queue | Policy, key | Payload | What it does |
|---|---|---|---|
| `mailbox.poll` | `exclusive`, key `mailboxId` | `{ mailboxId }` | Reads new mail since the stored position (research R1, R2). Per message: prefilter, batched classify, then for a recruiter message store it in its Recruiter Thread and send `thread.process`; for every message insert `seen_messages`. Stops the User's run at the first LLM error of class `auth`, `payment` or `rate_limit` and writes it to `llm_keys.last_error*` (`llm.stop-on-auth-error`); messages not yet decided stay unseen for the next poll. A login failure sets the mailbox to `error`. |
| `thread.process` | `exclusive`, key `threadId:messageId`, group `threadId` (one job per thread at a time) | `{ threadId, messageId }` | Extracts fields (contracts/llm.md) and updates the thread. Records Comp Points from stated pay (research R9). Makes a Draft unless the message is older than `drafts_not_before` or 14 days, or a Draft is already open: a Probe Reply for a new thread; for a recruiter answer after a sent Probe Reply, a Follow-up Reply whose variant is chosen in code (below). |
| `history.scan` | `exclusive`, key `mailboxId` | `{ mailboxId }` | Pages through mail since `now - history_months`, newest first, saving `history_cursor` after each page. Same steps as `mailbox.poll`. Threads whose last recruiter message is older than 14 days or than `drafts_not_before` get state `history` and no Draft (`history.drafts-recent-only`); all get Comp Points (`history.comp-points-only`). |
| `draft.send` | `exclusive`, key `draftId`, `retryLimit: 0` | `{ draftId }` | Loads the Draft only if `state = 'sending'`. Builds MIME with `Message-ID = outgoing_message_id`, `In-Reply-To`, `References`, `Subject: Re: <subject>`, `From` = the mailbox address. Gmail: `users.messages.send` with `threadId`. IMAP mailbox: SMTP send, then append to `\Sent` unless the host is Gmail's. Success: `sent`, an `out` row in `thread_messages`, thread `replied`. Refusal: `failed` with `send_error`. Publishes `inboxKeys.all`. |
| `draft.reconcile` | `singleton` | `{}` | For each Draft in `sending` with `sending_at` older than 10 minutes, searches Sent for `outgoing_message_id`; found → `sent`, not found → `failed` with "send not confirmed". Never sends. |
| `research.run` | `exclusive`, key `researchId` | `{ researchId }` | One LLM call (contracts/llm.md) with the thread's company, role, and the app's own Market Bucket and Role count for that company. Writes `report`, `state = done`. |
| `digest.send` | `exclusive`, key `${userSub}:${day}` | `{ userSub, day }` | Inserts `digest_sends` first (conflict: stop). Lists Drafts in `waiting` or `failed`, up to 10 Roles first seen since the last Digest that pass the User's Roles filter, and mailboxes newly in `error` with `disconnect_noted_at` null. Both lists empty: delete the row and stop (`digest.skip-empty`). Otherwise send through SMTP (research R10) and set `disconnect_noted_at`. |
| `collect.ats` | `singleton` | `{}` | For each company with `ats_type`, one GET (8 in flight). 404 sets `board_status = not_found`; 429 or 5xx ends that board. Upserts Roles on `(job_source_id, external_id)`, sets `last_seen_at`. Writes `job_source_runs`. Publishes `jobsKeys.all` to `null`. |
| `collect.hn` | `singleton` | `{}` | Two kinds of GET (research R7). Upserts Roles; creates companies by slug. |
| `collect.linkedin_guest` | `singleton` | `{}` | 4 search terms, first page each; stops at the first non-200 with status `blocked`. |
| `collect.levels_fyi` | `singleton` | `{}` | 38 board companies × 6 families, 3 s apart; stops at the first non-200 with status `blocked`. Upserts Job Source Comp Points on `(job_source_id, external_key)`. Publishes `marketKeys.all`. |
| `collect.uk_surveys` | `singleton` | `{}` | One GET per survey PDF; skips parsing when the sha256 matches the last run. |
| `cdio.notification` | `standard` | `{ watch, url, title, diffAdded }` | Lines to Roles under source `changedetection` (research R7). |
| `fx.refresh` | `singleton` | `{}` | One Frankfurter GET per missing day since the newest stored date (normally 1). |

## Follow-up variant, decided in code (`draft.followup-by-floor`)

1. Take the Comp Point the answer produced. No amount stated → `ask_band`.
2. `top` = the stated `total_max` (else `total_min`); if no total, the sum of the stated `max` (else `min`) of base, bonus and equity. Convert to GBP at today's rate.
3. Profile has no Floor → `call`. `top < floor_gbp` → `decline`. Otherwise → `call`.

The LLM gets the variant name only, never the Floor, current pay or `top`.

## Worker settings

- `new PgBoss({ host, port, user, database, password: () => readPasswordFile(...), max: 1, schema: "pgboss", application_name: "jobs-worker" })`, as Basket's `bossOptions`.
- Drizzle pool `JOB_POOL_MAX - 1` = 2.
- `localConcurrency`: `mailbox.poll` 4, `thread.process` 4 with `groupConcurrency: 1`, `history.scan` 1, `draft.send` 2, `collect.*` 1, `digest.send` 2.
- House model calls pass one in-process semaphore of size 1 (research R4).
- SIGTERM: `boss.stop({ graceful: true, timeout: 60_000 })`, then close the pool; `termination_grace_period_seconds = 75`.
