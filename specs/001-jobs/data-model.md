# Data model: Jobs

Drizzle tables in `src/server/db/schema.server.ts`, schema `public` of database `jobs`, beside the `@viktorbarzin/auth/schema` tables (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `member_checks`, `access_requests`). pg-boss uses schema `pgboss`. Staging schemas `job_hunter` and `recruiter_responder` live only between cut-over and the contract release (research R8).

Conventions: `uuid` ids with `defaultRandom()` unless noted; `timestamptz` everywhere; money `numeric(14,2)` in the original currency; a User is `user_sub varchar(255)`, the OIDC `sub` (the dev user's name in development, as the template's `items.owner_sub`).

## Per-user isolation

- Every User table carries `user_sub`, directly or through an `ON DELETE CASCADE` parent (`mailboxes` → `recruiter_threads` → `thread_messages`, `drafts`).
- Every `*.server.ts` query on such a table filters on the `sub` from `requireMember(request)` in the same statement, also for lookups by id. Another User's row answers 404, never 403.
- The worker reads per-user rows only by job payload ids and re-reads `user_sub` from the row.
- Shared tables (`companies`, `roles`, `job_sources`, `job_source_runs`, `comp_points`, `market_buckets`, `levels`, `fx_rates`) have no `user_sub`, except `companies.added_by_sub`, nulled on account deletion.
- Realtime: own data publishes to the User's `sub`; Roles and Market to `null`.

## Users and setup

### `profiles` (Profile, one per User)

| Column | Type | Notes |
|---|---|---|
| `user_sub` | varchar(255) PK | |
| `level` | varchar(32) null | one of the 7 `levels.slug` |
| `current_pay_gbp` | numeric(14,2) null | total yearly pay; private |
| `floor_gbp` | numeric(14,2) null | Floor; private (`profile.floor-private`) |
| `target_locations` | text[] not null default `{}` | legacy buckets, e.g. `london`, `remote_uk`; read only by the release before Places; migration 0011 copied them into `target_places`; dropped in a later release |
| `target_places` | text[] not null default `{}` | Place ids (`profile.location-search`), e.g. `city:2643743`, `remote:GB`; at most 10; every id must be a `places.id` when saved |
| `stack` | text[] not null default `{}` | |
| `probe_template` | text not null | default `DEFAULT_PROBE_TEMPLATE` (contracts/llm.md); migration 0006 moves a word-for-word copy of the previous default to it (`draft.template-upgrade`) |
| `probe_topics` | jsonb not null default `{"ticked":["pay_band","level","location"],"own":[]}` | Probe Topics (`profile.probe-topics`): `ticked`, catalogue ids from `src/lib/probe-topics.ts` in catalogue order, always with `pay_band`; `own`, up to 5 lines of at most 200 characters. Read through `parseStoredProbeTopics`; `saveProfile` and `saveInterview` (spec 002) write it only through `topicsToStore`, which runs `validateProbeTopics` |
| `digest_enabled` | boolean not null default true | `digest.opt-out` |
| `privacy_accepted_at` | timestamptz null | set on the privacy page; Users without it are routed there first (`access.privacy-page`) |
| `created_at`, `updated_at` | timestamptz | |

Validation: pay fields 0 to 10,000,000; at most 10 target Places (ids matching `PLACE_ID` in `src/lib/places.ts`, each one in `places`, else a 400 `unknown_place`), 30 stack items. Probe Topics: `probeTopicsInput`, then each own line must pass the numbers guard against the pay and Floor the write leaves stored (no money amount, no figure within 5% of either); a write that moves the Floor near a stored own line is refused too.

### `llm_keys` (LLM Key, at most one per User)

| Column | Type | Notes |
|---|---|---|
| `user_sub` | varchar(255) PK | |
| `kind` | varchar(24) | `openai_compatible` or `anthropic` |
| `base_url` | text null | required for `openai_compatible`, `https:` only |
| `model` | varchar(200) | |
| `secret` | bytea | AES-256-GCM (R6); AAD `llm_keys:secret:<user_sub>:<user_sub>` |
| `checked_at` | timestamptz | test call before saving |
| `last_error_class`, `last_error`, `last_error_at` | varchar(16), text, timestamptz | null after a working call; shown in the Inbox (`llm.stop-on-auth-error`) |

The Admin has no row; `member_checks.admin` selects the house model (R3, R4).

### `llm_usage` (`access.single-admin`)

`id` bigserial, `user_sub`, `purpose` (`classify`, `extract`, `follow_up`, `research`, `key_check`), `backend` (`house`, `openai_compatible`, `anthropic`), `model`, `ok` boolean, `error_class` null, `latency_ms` int, `at` timestamptz. Indexes `(at)`, `(user_sub, at)`. Deleted with the User.

## Mail

### `mailboxes` (Connected Mailbox)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_sub` | varchar(255) | |
| `kind` | varchar(8) | `gmail` or `imap` |
| `address` | varchar(320) | lower case |
| `status` | varchar(16) | `connected`, `disconnected`, `error` |
| `status_detail` | text null | last login or poll error |
| `imap_host`, `imap_port`, `smtp_host`, `smtp_port`, `username` | null for Gmail | hosts pass the R2 guard |
| `secret` | bytea null | IMAP/SMTP password or Google refresh token; null when disconnected |
| `google_account_hash` | char(64) null | sha256 of Google `sub`; joins `google_grant_ledger` |
| `gmail_history_id` | varchar(32) null | |
| `imap_uidvalidity`, `imap_last_uid` | bigint null | `INBOX` position |
| `sent_folder` | varchar(200) null | `\Sent` special-use path, found at connect |
| `last_polled_at` | timestamptz null | |
| `history_months` | smallint | 1, 3, 6 or 12, default 3 (`history.range-choice`); 0 if skipped (`history.skip`) |
| `history_state` | varchar(12) | `not_started`, `running`, `done`, `failed`, `skipped` |
| `history_cursor` | jsonb null | Gmail page token or last IMAP UID, to resume |
| `drafts_not_before` | timestamptz | no Draft for older recruiter messages; default connect time minus 14 days; launch time for the Admin (`migrate.no-admin-backlog`) |
| `disconnect_noted_at` | timestamptz null | Digest mentions a disconnect once |
| `created_at` | timestamptz | |

Unique `(user_sub, address)`. Index `(status)`.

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

Only `connected` mailboxes of a User with an LLM Key, or the Admin, are polled (`llm.no-key-no-mail`).

### `google_grant_ledger`

`google_account_hash` char(64) PK, `first_granted_at`. Never deleted, not linked to a User; row count tracks Google's lifetime 100-user cap (R1).

### `oauth_states`

`state` varchar(64) PK, `user_sub`, `code_verifier` varchar(128), `history_months` smallint, `expires_at` (10 minutes). Deleted on use; a sweep deletes expired rows.

### `seen_messages` (`mailbox.read-once`, `mailbox.recruiter-only-storage`)

`mailbox_id` FK cascade, `message_key` varchar(512), `seen_at`. PK `(mailbox_id, message_key)`. Key is the RFC 822 `Message-ID` without brackets, else `gmail:<id>` or `imap:<uidvalidity>:<uid>`. All that is kept of a non-recruiter message. Inserted in the same transaction as the message's outcome, so a crash before commit rereads it and a commit never does.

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
| `level` | varchar(32) null | canonical |
| `location`, `location_bucket`, `remote_policy` | text, varchar(32), varchar(8) null | `remote`, `hybrid`, `onsite` |
| `stack` | text[] default `{}` | |
| `stated_pay` | jsonb null | `{ currency, base:{min,max}, bonus:{min,max}, equity:{min,max}, total:{min,max}, text }`; any part null |
| `summary` | text null | one line |
| `state` | varchar(8) | `waiting`, `replied`, `ignored`, `history` |
| `origin` | varchar(8) | `live`, `history`, `migrated` |
| `last_recruiter_message_at` | timestamptz | |
| `extract_status` | varchar(16) | `ok`, `extract_failed`, `pending` |
| `created_at`, `updated_at` | timestamptz | |

Indexes `(user_sub, state, last_recruiter_message_at desc)`, `(mailbox_id, gmail_thread_id)`, `(user_sub, recruiter_email)`.

**Joining a thread**: a new recruiter message joins, in order: the thread holding its `In-Reply-To` or a `References` id; the Gmail `threadId`; an open thread of the same User with the same `recruiter_email`, normalised company and role title, and `last_recruiter_message_at` within 90 days.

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

`history` threads have no Draft; the spec's three states are the live ones.

### `thread_messages`

`id` uuid PK, `thread_id` FK cascade, `direction` (`in`, `out`), `rfc822_message_id` varchar(512), `in_reply_to` text null, `references` text null, `from_addr`, `from_name`, `to_addrs` text, `subject`, `body_text` text, `at` timestamptz. Unique `(thread_id, rfc822_message_id)`. HTML is converted to text on read, not stored.

### `drafts` (Draft)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `thread_id` | uuid FK cascade | |
| `user_sub` | varchar(255) | |
| `kind` | varchar(12) | `probe`, `follow_up` or `decline` |
| `variant` | varchar(12) null | `follow_up`: `ask_band`, `ask_package`, `ask_flex`, `decline` or `call` (`draft.followup-order`); `decline` on a `decline` Draft. A `sent` row's variant is what the Follow-up order counts as asked before |
| `reply_to_message_id` | uuid FK → thread_messages | recruiter message answered |
| `body_generated` | text | as made |
| `body_sent` | text null | as approved (`draft.approve-edit-ignore`) |
| `state` | varchar(8) | `waiting`, `sending`, `sent`, `ignored`, `failed` |
| `outgoing_message_id` | varchar(512) null | stored before the send |
| `send_error` | text null | |
| `approved_at`, `sending_at`, `sent_at` | timestamptz null | |
| `source` | varchar(8) null | how `body_generated` was made: `model` (the model's text, passed every check), `template` (a Probe Reply from the filled template after the model's was refused or failed, `draft.probe-refusals`) or `fixed` (a Follow-up Reply or decline from its variant's fixed text); null on Drafts made before migration `0007_draft_source`. Only a `model` Probe Reply may be an Auto Probe (spec 002 `autoprobe.model-text`) |
| `created_at` | timestamptz | |

Partial unique index `drafts_one_open_per_thread` on `(thread_id)` where `state in ('waiting','sending','failed')`. Index `(user_sub, state)`.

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

- Only the Approval server function moves a row to `sending`, writing `approved_at`, `body_sent`, `outgoing_message_id` and enqueuing `draft.send` in one transaction. The one other writer is the Auto Probe job, for Probe Replies only (spec 002 data-model.md).
- `draft.send` sends only a `sending` row with its `outgoing_message_id`, pg-boss `retryLimit: 0`. After a crash, the `draft.reconcile` schedule searches the mailbox's Sent for that Message-ID (IMAP `SEARCH HEADER Message-ID`, Gmail `q=rfc822msgid:`) after 10 minutes and sets `sent` or `failed`. Never sent twice.
- `failed` shows in the Inbox like `waiting`, with `send_error`.

### `company_research` (Company Research report)

`id` uuid PK, `user_sub`, `company_key` varchar(200) (company slug, else normalised name), `thread_id` uuid null FK set null, `report` text (Markdown), `backend`, `model`, `state` (`running`, `done`, `failed`), `error` null, `created_at`. Index `(user_sub, company_key, created_at desc)`. A `done` row under 24 hours old for the same `user_sub` and `company_key` is reused (`research.cache-24h`).

### `digest_sends`

`user_sub`, `day` date (Europe/London), `sent_at` null, `draft_count`, `role_count`, `error` null. PK `(user_sub, day)`; inserted before the send, so a same-day retry never sends twice (`digest.daily`).

## Roles and market (shared)

### `companies` (Company)

`id` serial PK, `legacy_id` int null unique, `slug` varchar(200) unique, `display_name`, `ats_type` varchar(12) null (`greenhouse`, `lever`, `ashby`), `ats_id` varchar(200) null, `board_status` varchar(12) null (`ok`, `not_found`, `error`), `added_by_sub` varchar(255) null, `created_at`. Unique `(ats_type, ats_id)` where both set. `jobs.add-company` parses `boards.greenhouse.io/<id>`, `job-boards.greenhouse.io/<id>`, `jobs.lever.co/<id>`, `jobs.ashbyhq.com/<id>`; other addresses are refused with the supported list.

### `job_sources` (Job Source)

`id` serial PK, `slug` unique: `greenhouse`, `lever`, `ashby`, `hn`, `linkedin_guest`, `changedetection`, `levels_fyi`, `uk_robert_walters`, `uk_hays`, `recruiter_mail` (origin of User Comp Points, never scheduled). `produces` (`roles`, `comp_points`), `enabled` boolean, `cron` varchar(32) null, `last_run_at`, `last_status` (`ok`, `partial`, `blocked`, `failed`), `last_error` null, `last_count` int.

### `job_source_runs`

`id` bigserial, `job_source_id` FK, `started_at`, `finished_at`, `status`, `requests` int, `roles_upserted` int, `points_upserted` int, `error` null. Index `(job_source_id, started_at desc)`. Evidence for `outcome.jobs-parity`.

### `roles` (Role)

| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `company_id` | int FK | |
| `job_source_id` | int FK | |
| `external_id` | varchar(200) | |
| `title`, `location` | text | |
| `location_bucket` | varchar(32) null | legacy `primary_location`; still written, read by nothing since Places |
| `remote_policy` | varchar(8) null | |
| `place_ids` | text[] null | the Places `location` names (`jobs.place-match`, below); null until matched, empty when it names none |
| `level` | varchar(32) | from the level mapper |
| `posted_at` | timestamptz null | |
| `apply_url` | text | original link |
| `description` | text null | |
| `pay_min`, `pay_max` | numeric(14,2) null | as published |
| `pay_currency` | char(3) null | |
| `dedup_key` | char(16) | legacy-compatible (R7) |
| `first_seen_at`, `last_seen_at` | timestamptz | |

Unique `(job_source_id, external_id)`. Indexes `(dedup_key)`, `(first_seen_at desc)`, `(location_bucket, level)`, `(company_id)`, GIN `(place_ids)`, and `(id)` where `place_ids` is null. `jobs.dedupe`: `DISTINCT ON (dedup_key)`, preferring the row with pay, then earliest `first_seen_at`. Roles from Recruiter Threads are not inserted; the thread is the record.

**Place matching** (`jobs.place-match`, `src/server/places/match.ts`): the location is cut into clauses at `;`, `|`, `•`, `/` outside brackets, new lines and a lower-case " or " ("OR" in capitals is Oregon). In each clause the longest run of words that is a Place name (`place_names`), a state or province (context only), a region word or a work-mode word becomes a mention. A city takes the candidate the clause's other mentions agree with ("Paris, TX"), else the most populous; mentions that only confirm it ("CA", "United States") are used up. An office or hybrid clause gives `city:<id>` plus its `country:<CC>`, or `country:<CC>` alone; a remote clause (a remote word, a region word, or `remote_policy = 'remote'` when no clause has a mode word) gives `remote:<CC>` for each country, city or state named and the remote regions named ("anywhere" only when nothing else is named: "Remote - Anywhere in the US" is `remote:US`), and with a remote word but nothing named the countries of the other clauses, else `remote:any` unless the clause holds a word-like code it cannot place. A city named like a common word ("Reading", "Sale", "Best") is a city only when the clause names its country or state too; "Rest of World" is `remote:any`. A word-like code (IN, IT, AT, BE, NO) names a Place only when it confirms another name, or alone with a remote word ("Remote, IN" is `remote:IN`). "Hybrid", "Distributed" and empty name nothing. Roles are matched at ingest (`upsertRoles`) and by `roles.match-places` where `place_ids` is null (contracts/jobs.md).

**Ranking** (`jobs.rank-by-profile`): if the Profile has `target_places`, filter to Roles whose `place_ids` overlap the targets plus, for each remote target, its `places.regions` (`remote:CH` also takes `remote:EMEA` and `remote:any`); a Role with no Place, or not matched yet, is left out. Order by `abs(rank - profile rank)` from `levels`, then stack overlap, then `first_seen_at desc`. An explicit `locations` filter uses the same rule.

### `places` (Place) and `place_names`

Shared, loaded by migration 0010, which `scripts/places/generate.ts` writes from the GeoNames dump (CC BY 4.0): every city of cities15000 except feature codes PPLX, PPLH, PPLQ and PPLW, with the five New York boroughs folded into New York City (31,844 cities); the 252 countries of countryInfo; a remote Place for each country; and the remote regions EU, EMEA, APAC and anywhere. To refresh, rerun the script into a new migration.

| Column | Type | Notes |
|---|---|---|
| `id` | varchar(24) PK | `city:<GeoNames id>`, `country:<CC>`, `remote:<CC>`, `remote:EU`, `remote:EMEA`, `remote:APAC`, `remote:any` |
| `kind` | varchar(8) | `city`, `country`, `remote` |
| `name` | text | GeoNames name, e.g. "Zürich" |
| `label` | text | what the UI, the agent API and the Fit prompt show: "Zürich, Switzerland", "Switzerland", "Remote, Switzerland"; a city whose name repeats in its country adds the admin1 name ("Portland, Oregon, United States") |
| `country_code` | char(2) null | null only for the remote regions |
| `admin1`, `admin1_name` | varchar(20), text null | cities: GeoNames admin1 code and name |
| `continent` | char(2) null | countries and remote countries |
| `regions` | text[] not null | remote Places: the regions that hold it, e.g. `{remote:EU,remote:EMEA,remote:any}`; EU is the 27 members, EMEA is continents EU and AF plus the Middle East and Caucasus, APAC is AS and OC otherwise |
| `population` | bigint | regions rank above every country in search |

`place_names`: `key` text, `place_id` FK (cascade); PK `(key, place_id)`, index `key text_pattern_ops` for prefix search. Keys are `placeKey` (no accents, lower case, `&` as "and", dots and apostrophes dropped, other runs of non-letters one space). A city has its name, ASCII name, and GeoNames alternate names of 4 letters or more in English, abbreviations and its country's languages that are Latin script, not historic and not colloquial, plus aliases such as NYC, SF and Bangalore; a key that is another country's name is dropped. A country has its name, ISO alpha-3 code and English names; its remote Place has those and "remote <name>".

### `levels`

`slug` varchar(32) PK, `display_name`, `rank` int: entry 10, mid 30, senior 50, staff 70, senior_staff 80, principal 90, distinguished 100 (legacy `level_mapper.py`).

### `fx_rates`

`date` date, `currency` char(3), `gbp_rate` numeric(18,8) (GBP per unit). PK `(date, currency)`.

### `comp_points` (Comp Point)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `origin` | varchar(16) | `recruiter_mail` or `job_source` |
| `job_source_id` | int FK | `recruiter_mail` row for User points |
| `external_key` | varchar(300) null | Job Source points only |
| `dedupe_key` | char(64) null | recruiter-mail points only (R9) |
| `company_id` | int FK | |
| `level` | varchar(32) null | |
| `location_bucket` | varchar(32) | `unspecified` when unknown |
| `currency` | char(3) | original (`market.fx-gbp`) |
| `base_min`, `base_max`, `bonus_min`, `bonus_max`, `equity_min`, `equity_max`, `total_min`, `total_max` | numeric(14,2) null | yearly; unstated parts null |
| `observed_on` | date | first seen; FX date |
| `last_seen_on` | date | |
| `seen_by_users` | int not null default 0 | ADR-0003 |
| `created_at` | timestamptz | |

Unique `(dedupe_key)` where not null; unique `(job_source_id, external_key)` where not null; index `(company_id, level, location_bucket)`. No column links a Comp Point to a thread, recruiter or User (ADR-0003).

### `comp_point_sightings`

`comp_point_id` FK cascade, `user_sub`, `seen_at`. PK `(comp_point_id, user_sub)`. Deleted with the User.

### `market_buckets` (Market Bucket counter)

`company_id`, `level`, `location_bucket`, `user_count` int. PK `(company_id, level, location_bucket)`; unknown `level` is `''` so the key has no nulls. Incremented on a User's first sighting in the bucket; never decremented (R9).

## Account deletion (`account.delete`, `account.delete-keeps-comp-points`)

1. Revoke each Gmail refresh token (R1), one attempt each; a failure is logged and deletion continues.
2. One transaction for the `sub`: delete `comp_point_sightings`, `mailboxes` (cascades `seen_messages`, `recruiter_threads`, `thread_messages`, `drafts`), `company_research`, `llm_keys`, `llm_usage`, `digest_sends`, `oauth_states`, `profiles`; null `companies.added_by_sub`; delete `member_checks` and `auth_user` (cascades sessions and accounts). `comp_points.seen_by_users` and `market_buckets.user_count` stay.
3. Clear the session cookie, redirect to `/goodbye`. The Authentik account is shared with other homelab apps and stays; the privacy page says so.
