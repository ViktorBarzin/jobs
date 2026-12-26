# Data model: Jobs

Phase 1 for [plan.md](plan.md). Drizzle tables in `src/server/db/schema.server.ts`, all in schema `public` of database `jobs`, beside the identity tables from `@viktorbarzin/auth/schema` (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `member_checks`, `access_requests`). pg-boss keeps its own schema `pgboss`. The legacy staging schemas `job_hunter` and `recruiter_responder` exist only between cut-over and the contract release (research R8).

Conventions: `uuid` ids with `defaultRandom()` unless noted; `timestamptz` everywhere; money as `numeric(14,2)` in the original currency; a User is keyed by `user_sub varchar(255)`, the OIDC `sub` (the dev user's name in development, as the template's `items.owner_sub`).

## Per-user isolation

- Every table that holds a User's data carries `user_sub`, directly or through a parent with `ON DELETE CASCADE` (`mailboxes` → `recruiter_threads` → `thread_messages`, `drafts`).
- Every query in `*.server.ts` that reads such a table takes the `sub` from `requireMember(request)` and filters on it in the same statement, also when it looks a row up by id. A row of another User answers 404, never 403, so ids do not leak existence.
- The worker reads per-user rows only through the job payload's ids and re-reads `user_sub` from the row.
- Shared tables (`companies`, `roles`, `job_sources`, `job_source_runs`, `comp_points`, `market_buckets`, `levels`, `fx_rates`) hold no `user_sub`, except `companies.added_by_sub`, which account deletion sets to null.
- Realtime: a User's own data publishes to their `sub`; Roles and Market publish to `null`.

## Users and setup

### `profiles` (Profile, one per User)

| Column | Type | Notes |
|---|---|---|
| `user_sub` | varchar(255) PK | |
| `level` | varchar(32) null | one of the 7 `levels.slug` |
| `current_pay_gbp` | numeric(14,2) null | total yearly pay; private |
| `floor_gbp` | numeric(14,2) null | the Floor; private (`profile.floor-private`) |
| `target_locations` | text[] not null default `{}` | location buckets, e.g. `london`, `remote_uk` |
| `stack` | text[] not null default `{}` | |
| `probe_template` | text not null | default ported from recruiter-responder's `WARM_ENGAGE_SYSTEM` voice (contracts/llm.md) |
| `digest_enabled` | boolean not null default true | `digest.opt-out` |
| `privacy_accepted_at` | timestamptz null | set on the privacy page; the app routes a User without it there first (`access.privacy-page`) |
| `created_at`, `updated_at` | timestamptz | |

Validation: `floor_gbp` and `current_pay_gbp` between 0 and 10,000,000; at most 10 target locations and 30 stack items.

### `llm_keys` (LLM Key, at most one per User)

| Column | Type | Notes |
|---|---|---|
| `user_sub` | varchar(255) PK | |
| `kind` | varchar(24) | `openai_compatible` or `anthropic` |
| `base_url` | text null | required for `openai_compatible`, `https:` only |
| `model` | varchar(200) | |
| `secret` | bytea | AES-256-GCM (research R6); AAD `llm_keys:secret:<user_sub>:<user_sub>` |
| `checked_at` | timestamptz | the test call before saving |
| `last_error_class`, `last_error`, `last_error_at` | varchar(16), text, timestamptz | null when the last call worked; the Inbox shows it (`llm.stop-on-auth-error`) |

The Admin has no row; the house model is chosen by `member_checks.admin` (research R3, R4).

### `llm_usage` (Admin's usage view, `access.single-admin`)

`id` bigserial, `user_sub`, `purpose` (`classify`, `extract`, `follow_up`, `research`, `key_check`), `backend` (`house`, `openai_compatible`, `anthropic`), `model`, `ok` boolean, `error_class` null, `latency_ms` int, `at` timestamptz. Index `(at)`, `(user_sub, at)`. Deleted with the User.

## Mail

### `mailboxes` (Connected Mailbox)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_sub` | varchar(255) | |
| `kind` | varchar(8) | `gmail` or `imap` |
| `address` | varchar(320) | lower case |
| `status` | varchar(16) | `connected`, `disconnected`, `error` (state machine below) |
| `status_detail` | text null | the last login or poll error shown in Settings |
| `imap_host`, `imap_port`, `smtp_host`, `smtp_port`, `username` | null for Gmail | hosts pass the guard in research R2 |
| `secret` | bytea null | IMAP/SMTP password or Google refresh token; null when disconnected |
| `google_account_hash` | char(64) null | sha256 of the Google `sub`; joins `google_grant_ledger` |
| `gmail_history_id` | varchar(32) null | |
| `imap_uidvalidity`, `imap_last_uid` | bigint null | `INBOX` position |
| `sent_folder` | varchar(200) null | `\Sent` special-use path, found at connect |
| `last_polled_at` | timestamptz null | |
| `history_months` | smallint | 1, 3, 6 or 12; default 3 (`history.range-choice`); 0 when the User skipped the History Scan (`history.skip`) |
| `history_state` | varchar(12) | `not_started`, `running`, `done`, `failed`, `skipped` |
| `history_cursor` | jsonb null | Gmail page token or the last IMAP UID done, so a restarted scan resumes |
| `drafts_not_before` | timestamptz | no Draft for a recruiter message older than this; default the connect time minus 14 days; the legacy import sets launch time for the Admin (`migrate.no-admin-backlog`) |
| `disconnect_noted_at` | timestamptz null | the Digest mentions a disconnect once |
| `created_at` | timestamptz | |

Unique `(user_sub, address)`. Index `(status)`.

**State machine**

```mermaid
stateDiagram-v2
  [*] --> connected: connect (logins checked / Google consent)
  connected --> error: poll login refused, refresh token invalid
  error --> connected: reconnect
  connected --> disconnected: User disconnects (secret deleted, Google revoked)
  error --> disconnected: User disconnects
  disconnected --> connected: reconnect same address (row reused)
  [*] --> disconnected: legacy import creates the Admin's address
```

Only `connected` mailboxes of a User who has an LLM Key or is the Admin are polled (`llm.no-key-no-mail`).

### `google_grant_ledger`

`google_account_hash` char(64) PK, `first_granted_at`. Never deleted, not linked to a User; its row count is the app's view of Google's lifetime 100-user cap (research R1).

### `oauth_states`

`state` varchar(64) PK, `user_sub`, `code_verifier` varchar(128), `history_months` smallint, `expires_at` (10 minutes). Deleted on use; a sweep deletes expired rows.

### `seen_messages` (`mailbox.read-once`, `mailbox.recruiter-only-storage`)

`mailbox_id` FK cascade, `message_key` varchar(512), `seen_at`. PK `(mailbox_id, message_key)`. `message_key` is the RFC 822 `Message-ID` without brackets, or, when a message has none, `gmail:<id>` or `imap:<uidvalidity>:<uid>`. This is all that is kept of a message that is not in a Recruiter Thread. A message's key is inserted in the same transaction as its outcome (skipped, not a recruiter, or stored in a thread), so a crash before commit means the message is read again, and a commit means never again.

### `recruiter_threads` (Recruiter Thread)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_sub` | varchar(255) | |
| `mailbox_id` | uuid FK → mailboxes, cascade | |
| `gmail_thread_id` | varchar(32) null | |
| `subject` | text | |
| `recruiter_name`, `recruiter_email` | text, varchar(320) | |
| `recruiter_kind` | varchar(8) | `agency` or `in_house` (`triage.recruiter-detect`) |
| `company_name` | text null | as stated |
| `company_id` | int FK → companies null | matched by slug |
| `role_title` | text null | |
| `level` | varchar(32) null | canonical level |
| `location`, `location_bucket`, `remote_policy` | text, varchar(32), varchar(8) null | `remote`, `hybrid`, `onsite` |
| `stack` | text[] default `{}` | |
| `stated_pay` | jsonb null | `{ currency, base:{min,max}, bonus:{min,max}, equity:{min,max}, total:{min,max}, text }`; any part may be null |
| `summary` | text null | one line |
| `state` | varchar(8) | `waiting`, `replied`, `ignored`, `history` (below) |
| `origin` | varchar(8) | `live`, `history`, `migrated` |
| `last_recruiter_message_at` | timestamptz | |
| `extract_status` | varchar(16) | `ok`, `extract_failed`, `pending` |
| `created_at`, `updated_at` | timestamptz | |

Indexes `(user_sub, state, last_recruiter_message_at desc)`, `(mailbox_id, gmail_thread_id)`, `(user_sub, recruiter_email)`.

**Joining a thread** (edge case "same role twice"): a new recruiter message joins, in order, the thread holding its `In-Reply-To` or a `References` id; the Gmail `threadId`; or an open thread of the same User with the same `recruiter_email`, the same normalised company and role title, and `last_recruiter_message_at` within 90 days.

**State machine**

```mermaid
stateDiagram-v2
  [*] --> waiting: new recruiter mail, Draft made
  [*] --> history: History Scan older than 14 days, or migrated
  waiting --> replied: Draft sent
  waiting --> ignored: Draft ignored
  replied --> waiting: recruiter answers, Follow-up Reply made
  ignored --> waiting: recruiter writes again
  history --> waiting: recruiter writes again after drafts_not_before
```

`history` holds threads with no Draft; the spec's three states are the live ones.

### `thread_messages`

`id` uuid PK, `thread_id` FK cascade, `direction` (`in`, `out`), `rfc822_message_id` varchar(512), `in_reply_to` text null, `references` text null, `from_addr`, `from_name`, `to_addrs` text, `subject`, `body_text` text, `at` timestamptz. Unique `(thread_id, rfc822_message_id)`. HTML bodies are converted to text on read and not stored.

### `drafts` (Draft)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `thread_id` | uuid FK cascade | |
| `user_sub` | varchar(255) | |
| `kind` | varchar(12) | `probe` or `follow_up` |
| `variant` | varchar(12) null | for `follow_up`: `decline`, `call`, `ask_band` (`draft.followup-by-floor`) |
| `reply_to_message_id` | uuid FK → thread_messages | the recruiter message it answers |
| `body_generated` | text | as made |
| `body_sent` | text null | as approved, edited or not (`draft.approve-edit-ignore`) |
| `state` | varchar(8) | `waiting`, `sending`, `sent`, `ignored`, `failed` |
| `outgoing_message_id` | varchar(512) null | generated and stored before the send |
| `send_error` | text null | |
| `approved_at`, `sending_at`, `sent_at` | timestamptz null | |
| `created_at` | timestamptz | |

Partial unique index `drafts_one_open_per_thread` on `(thread_id)` where `state in ('waiting','sending','failed')`. Index `(user_sub, state)`.

**State machine** (`draft.approval-required`, `draft.send-in-thread`, edge case "send fails")

```mermaid
stateDiagram-v2
  [*] --> waiting: generated, guard passed
  waiting --> sending: Approval (one UPDATE ... WHERE state in (waiting, failed))
  failed --> sending: Approval again
  waiting --> ignored: User ignores
  failed --> ignored: User ignores
  sending --> sent: provider accepted
  sending --> failed: provider refused, or reconcile found no copy in Sent
  sending --> sent: reconcile found outgoing_message_id in Sent
```

- The only path to `sending` is the Approval server function, which writes `approved_at`, `body_sent` and `outgoing_message_id` and enqueues `draft.send` inside the same transaction. No job creates a `sending` row, so `outcome.zero-unapproved-sends` holds by construction.
- `draft.send` sends only a row it finds in `sending` with its `outgoing_message_id`, with pg-boss `retryLimit: 0`. A crash leaves the row in `sending`; the `draft.reconcile` schedule looks for that Message-ID in the mailbox's Sent (IMAP `SEARCH HEADER Message-ID`, Gmail `q=rfc822msgid:`) after 10 minutes and moves it to `sent` or `failed`. A Draft is never sent twice.
- `failed` shows in the Inbox like `waiting`, with `send_error`.

### `company_research` (Company Research report)

`id` uuid PK, `user_sub`, `company_key` varchar(200) (company slug, or the normalised name when no company row exists), `thread_id` uuid null FK set null, `report` text (Markdown), `backend`, `model`, `state` (`running`, `done`, `failed`), `error` null, `created_at`. Index `(user_sub, company_key, created_at desc)`. A request reuses a `done` row younger than 24 hours for the same `user_sub` and `company_key` (`research.cache-24h`).

### `digest_sends`

`user_sub`, `day` date (Europe/London), `sent_at` null, `draft_count`, `role_count`, `error` null. PK `(user_sub, day)`; inserted before the send, so a retry on the same day never sends twice (`digest.daily`).

## Roles and market (shared)

### `companies` (Company)

`id` serial PK, `legacy_id` int null unique, `slug` varchar(200) unique, `display_name`, `ats_type` varchar(12) null (`greenhouse`, `lever`, `ashby`), `ats_id` varchar(200) null, `board_status` varchar(12) null (`ok`, `not_found`, `error`), `added_by_sub` varchar(255) null, `created_at`. Unique `(ats_type, ats_id)` where both are set. `jobs.add-company` parses a board address (`boards.greenhouse.io/<id>`, `job-boards.greenhouse.io/<id>`, `jobs.lever.co/<id>`, `jobs.ashbyhq.com/<id>`) into `ats_type` and `ats_id`; any other address is refused with the list of supported boards.

### `job_sources` (Job Source)

`id` serial PK, `slug` unique: `greenhouse`, `lever`, `ashby`, `hn`, `linkedin_guest`, `changedetection`, `levels_fyi`, `uk_robert_walters`, `uk_hays`, `recruiter_mail` (the origin of User Comp Points, never scheduled). `produces` (`roles`, `comp_points`), `enabled` boolean, `cron` varchar(32) null, `last_run_at`, `last_status` (`ok`, `partial`, `blocked`, `failed`), `last_error` null, `last_count` int.

### `job_source_runs`

`id` bigserial, `job_source_id` FK, `started_at`, `finished_at`, `status`, `requests` int, `roles_upserted` int, `points_upserted` int, `error` null. Index `(job_source_id, started_at desc)`. It is the evidence for `outcome.jobs-parity`.

### `roles` (Role)

| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `company_id` | int FK | |
| `job_source_id` | int FK | |
| `external_id` | varchar(200) | |
| `title`, `location` | text | |
| `location_bucket` | varchar(32) null | legacy `primary_location` |
| `remote_policy` | varchar(8) null | |
| `level` | varchar(32) | from the level mapper |
| `posted_at` | timestamptz null | |
| `apply_url` | text | the original link |
| `description` | text null | |
| `pay_min`, `pay_max` | numeric(14,2) null | as published |
| `pay_currency` | char(3) null | |
| `dedup_key` | char(16) | legacy-compatible (research R7) |
| `first_seen_at`, `last_seen_at` | timestamptz | |

Unique `(job_source_id, external_id)`. Indexes `(dedup_key)`, `(first_seen_at desc)`, `(location_bucket, level)`, `(company_id)`. `jobs.dedupe`: the Roles query takes `DISTINCT ON (dedup_key)` and keeps the row with pay, then the earliest `first_seen_at`. A Role from a Recruiter Thread is not inserted here; the thread itself is the record.

**Ranking** (`jobs.rank-by-profile`): filter to the User's `target_locations` (plus `remote_policy = 'remote'`) when the Profile has any; order by level distance from the Profile level (`abs(rank - profile rank)`, ranks from `levels`), then stack overlap count, then `first_seen_at desc`.

### `levels`

`slug` varchar(32) PK, `display_name`, `rank` int: entry 10, mid 30, senior 50, staff 70, senior_staff 80, principal 90, distinguished 100 (legacy `level_mapper.py`).

### `fx_rates`

`date` date, `currency` char(3), `gbp_rate` numeric(18,8) (GBP per 1 unit). PK `(date, currency)`.

### `comp_points` (Comp Point)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `origin` | varchar(16) | `recruiter_mail` or `job_source` |
| `job_source_id` | int FK | `recruiter_mail` row for User points |
| `external_key` | varchar(300) null | Job Source points only |
| `dedupe_key` | char(64) null | recruiter-mail points only (research R9) |
| `company_id` | int FK | |
| `level` | varchar(32) null | |
| `location_bucket` | varchar(32) | `unspecified` when unknown |
| `currency` | char(3) | original currency (`market.fx-gbp`) |
| `base_min`, `base_max`, `bonus_min`, `bonus_max`, `equity_min`, `equity_max`, `total_min`, `total_max` | numeric(14,2) null | yearly; what was stated, the rest null |
| `observed_on` | date | first seen; FX date |
| `last_seen_on` | date | |
| `seen_by_users` | int not null default 0 | ADR-0003 |
| `created_at` | timestamptz | |

Unique `(dedupe_key)` where not null; unique `(job_source_id, external_key)` where not null; index `(company_id, level, location_bucket)`. No column links a Comp Point to a thread, a recruiter or a User (ADR-0003).

### `comp_point_sightings`

`comp_point_id` FK cascade, `user_sub`, `seen_at`. PK `(comp_point_id, user_sub)`. Deleted with the User.

### `market_buckets` (Market Bucket counter)

`company_id`, `level`, `location_bucket`, `user_count` int. PK `(company_id, level, location_bucket)`; `level` uses `''` for unknown so the key has no nulls. Incremented once when a User records their first sighting in the bucket; never decremented (research R9).

## Account deletion (`account.delete`, `account.delete-keeps-comp-points`)

1. For each Gmail mailbox, decrypt the refresh token and revoke it (research R1). One attempt each; a failure is logged and the deletion goes on, since the token is deleted next anyway.
2. One transaction: delete `comp_point_sightings`, `mailboxes` (cascades `seen_messages`, `recruiter_threads`, `thread_messages`, `drafts`), `company_research`, `llm_keys`, `llm_usage`, `digest_sends`, `oauth_states`, `profiles` for the `sub`; set `companies.added_by_sub` to null; delete `member_checks` and `auth_user` (cascades sessions and accounts). `comp_points.seen_by_users` and `market_buckets.user_count` are not touched.
3. Clear the session cookie and redirect to `/goodbye`. The person's Authentik account is shared with other homelab apps and stays; the privacy page says so.
