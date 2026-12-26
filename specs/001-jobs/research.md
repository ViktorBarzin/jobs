# Research: Jobs

Phase 0 for [plan.md](plan.md). Live checks on 2026-12-26 were read-only (`psql` in `BEGIN READ ONLY` on CNPG primary `pg-cluster-v18-2`, namespace `dbaas`; Loki; Vault key names). No Google, LLM or job-board API was called.

## R1. Gmail connect: scopes, unverified app, sync, send, revoke

**Decision**

- One Google OAuth web client, **External**, **In production**, unverified. Scopes `openid`, `email`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.send`; `access_type=offline`, `prompt=consent`, PKCE, a `state` row.
- Gmail REST API, not IMAP. Polls use `users.history.list` from the stored `historyId`, falling back on 404 to `users.messages.list` `q=after:<epoch of last poll>`. The History Scan lists with `q=after:YYYY/MM/DD` and gets `format=metadata` for the prefilter (R12), `format=full` only for what passes.
- Send with `users.messages.send` `{ raw, threadId }`: `In-Reply-To` = the recruiter's last `Message-ID`, `References` = theirs plus that id, `Subject` = thread subject with one `Re: `.
- Disconnect and deletion `POST https://oauth2.googleapis.com/revoke` with the refresh token, form-encoded, then delete the ciphertext; a 400 still deletes it.
- `google_grant_ledger` counts hashed Google account ids that ever consented. At 100, or on Google's cap error, the Gmail button becomes the IMAP form with the spec's edge-case message.

**Why**

- `gmail.send` is sensitive; every scope that reads bodies (`gmail.readonly`, `gmail.modify`, `https://mail.google.com/`) is restricted, as is `gmail.metadata`, which cannot use `q=` or `format=full` (https://developers.google.com/workspace/gmail/api/auth/scopes). `gmail.readonly` + `gmail.send` is the smallest pair.
- IMAP XOAUTH2 needs `https://mail.google.com/` (https://developers.google.com/workspace/gmail/imap/xoauth2-protocol).
- Unverified apps get 100 new users for the project's lifetime, never reset (https://support.google.com/cloud/answer/7454865, https://support.google.com/cloud/answer/15549945). No page (7454865, 15549945, 13463817) says a revoke frees a slot, so the ledger never shrinks.
- Production refresh tokens expire on revocation, 6 months unused, or a password change (https://developers.google.com/identity/protocols/oauth2); **Testing** status expires grants after 7 days (15549945), forcing weekly reconnects.
- A `historyId` lasts about a week, sometimes hours; expired gives 404 (https://developers.google.com/workspace/gmail/api/guides/sync).
- Quota: 6,000 units a minute per user; `history.list` 2, `messages.list` 5, `messages.get` 20 (60 `full`), `messages.send` 100 (https://developers.google.com/workspace/gmail/api/reference/quota). A 5-minute poll is far below.
- Threading rules: https://developers.google.com/workspace/gmail/api/guides/threads. Revoke takes either token, returns 200, drops all scopes (https://developers.google.com/identity/protocols/oauth2/web-server).

**Policy risk.** Restricted scopes need verification (https://support.google.com/cloud/answer/13463817), and the personal-use exception needs users all known personally (https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification); open sign-up does not fit. Google can restrict the project. Fallback: IMAP with an app password; `GMAIL_CONNECT=off` hides the button.

**Rejected:** IMAP + XOAUTH2 (restricted full-mail scope, no gain); `gmail.modify` (restricted, allows trashing); Testing status (7-day re-consent); paid CASA assessment (zero new spend).

## R2. IMAP and SMTP from Bun

**Decision**

- `imapflow` 2.x and `nodemailer` 11.x, exact versions pinned.
- IMAP: 993 implicit TLS, other ports STARTTLS; reads use `BODY.PEEK[]` only. State: `UIDVALIDITY` and last `INBOX` UID; a poll fetches `${lastUid + 1}:*`, and a changed `UIDVALIDITY` falls back to `SEARCH SINCE <last poll date>`. The History Scan uses `SEARCH SINCE <date>`, headers first, full sources only for what passes.
- SMTP: 465 `secure: true`; 587 `secure: false, requireTLS: true`. `transport.verify()` checks the login at connect. After a non-Gmail send, the message is appended to `\Sent` over IMAP.
- Connect checks both logins and names the one that failed (`mailbox.imap-smtp`), one attempt each.
- Poll every 5 minutes from a pg-boss schedule (R11), one short connection per mailbox. No IDLE.
- Host guard: resolve once, refuse private, loopback, link-local and cluster ranges, connect to that IP with the entered name as servername. `MAILBOX_HOST_ALIASES` maps `mail.viktorbarzin.me` to `mailserver.mailserver.svc.cluster.local` (servername `mail.viktorbarzin.me`) for the Admin's me@ and spam@.

**Why**

- Both READMEs say they run on Bun (https://github.com/postalsys/imapflow, https://github.com/nodemailer/nodemailer); Bun's `node:net` is complete and `node:tls` lacks only OCSP stapling, session events and renegotiation, none used (https://bun.com/docs/runtime/nodejs-compat).
- House precedent: Wrongmove runs `imapflow` 2.12.2 and `nodemailer` 10.6.1 on Bun, with STARTTLS on 587 to the mailserver (`~/code/realestate-crawler/web` `src/server/alerts/imap-mailbox.server.ts`, `email.server.ts`; infra `stacks/real-estate-crawler/wrongmove.tf`).
- oven-sh/bun #11420 (imapflow slowness) fixed in 1.2.10; #10329 (nodemailer pooled socket) fixed in 1.1.23. Needs Bun 1.4.3+.
- imapflow forbids other commands inside a `fetch` loop (Context7 `/postalsys/imapflow`), so UIDs come first and bodies in a second pass.
- Gmail ends IMAP sessions after about 24 hours (https://developers.google.com/workspace/gmail/imap/imap-smtp). A 5-minute poll meets `mailbox.poll` and `outcome.probe-within-10min`. TripIt refuses private-IP hosts with a 400 (memory #15480).

**Rejected:** IDLE per mailbox (unbounded connections); hand-written client on `Bun.connect` (no maintained library); `emailjs-imap-client` (unmaintained).

## R3. Open sign-up and the Admin

**Decision**

- `signup_mode = "open"`; app env `SIGNUP_MODE=open`, so `@viktorbarzin/auth` files no access request.
- `admin_user_pks = [viktor]`, `initial_user_pks = [viktor]`. The Admin is whoever is in "Jobs Admins" (`user.admin`), checked with `appAuth.requireAdmin(user)`. The worker reads `member_checks.admin` for the `sub`, refreshed on sign-in and every 15 minutes of use.
- Open mode adds only people who enrol through this app. An existing Authentik account in none of this app's groups gets Authentik's access-denied page; the Admin adds them to "Jobs Users" by hand. The privacy page has a mailto for this.

**Why**

- `onVerifiedProfile` files a request only when `cfg.signup === "request"` (`node_modules/@viktorbarzin/auth/dist/app-auth.js` lines 241-280); `membershipFromGroups` puts admins in the admins group (`dist/membership.js`); `requireAdmin` re-checks with `adminRecheckMaxAgeMs`.
- In open mode the signup flow skips the invite code, shows Turnstile and adds new people to the group (`modules/authentik/app_signup/main.tf` lines 8-16); `existing_account_state_prefix` is request mode only. Jobs is the first open-mode caller. `admin_user_pks` is authoritative (`access.single-admin`).

**Rejected:** extending `app_signup` for existing accounts in open mode (right fix, separate module change, not needed for launch); `ADMIN_SUB` env var (second source of truth).

## R4. House model: claude-agent-service no-tools mode

**Decision**

- The Admin's back end is the OpenAI-compatible adapter (R5) at `http://claude-agent-restricted.claude-agent.svc.cluster.local:8080/v1/chat/completions`, `Authorization: Bearer <CLAUDE_AGENT_TOKEN>`, body `{ model, messages, no_tools: true }`.
- `haiku` for classify and extract, `sonnet` for Follow-up Replies and Company Research.
- Timeout 900 s. 503 `{error:"execution failed"}` is transient (next poll retries); 401 stops the run.
- A semaphore of 1 around house calls, so the History Scan never fills the shared queue.
- `CLAUDE_AGENT_TOKEN`: Vault `secret/claude-agent-service` `api_bearer_token` copied to `secret/jobs` `claude_agent_token`, as Basket and Wrongmove do.

**Why**

- `no_tools` (`~/code/claude-agent-service/app/main.py` lines 168, 862; `app/no_tools.py`) runs the CLI with `--tools ""`, `--strict-mcp-config`, `--disable-slash-commands` in an empty directory, meeting `triage.no-tools`. `SUPPORTED_MODELS` haiku, sonnet, opus; `DEFAULT_MODEL = "sonnet"`; timeout 900 s; `OPENAI_COMPAT_BUDGET_USD = 2.0` (lines 93-107); extra fields such as `response_format` are dropped.
- The restricted pod has no Vault token, git-crypt key or RBAC (infra `stacks/claude-agent-service/restricted.tf` lines 1-21); recruiter-responder already called it. ADR-0002: about 2 minutes per call, one queue.

**Rejected:** main `claude-agent` pod (holds Viktor's rights, mail is untrusted); Anthropic API key (new spend).

## R5. LLM adapter and JSON extraction

**Decision**

- One interface, `complete({ system, user, maxTokens }) -> text`, two back ends:
  - **openai-compatible**: `POST {baseUrl}/chat/completions`, Bearer, `{ model, messages, temperature: 0, max_tokens }`; the house model adds `no_tools: true`.
  - **anthropic**: `POST https://api.anthropic.com/v1/messages`, `x-api-key`, `anthropic-version: 2023-06-01`, `{ model, system, messages, max_tokens, temperature: 0 }`.
- The prompt carries the JSON shape and says "Respond with one JSON object only"; the adapter strips fences, parses, validates with zod, and retries once quoting the error. A second failure marks the item `extract_failed`; the thread still shows the fields it has. No native `response_format` or `output_config`.
- Error classes:

  | Class | When | Effect |
  |---|---|---|
  | `auth` | 401, 403 | stop the User's run, show the error (`llm.stop-on-auth-error`) |
  | `payment` | 402; 429 with `insufficient_quota`, `credit_balance_exhausted`, `*_spend_limit_exceeded`; Anthropic 429 `enforced_spend_limit_reached`; Anthropic 400 naming "usage limits" | stop the run |
  | `rate_limit` | any other 429 | stop the run |
  | `transient` | 5xx, 529, timeout, network error | end this item; next run retries |
  | `bad_output` | 2xx, unparseable after the retry | mark the item |

- The key check (`llm.user-key`) is one call asking for `{"ok":true}`; `auth`, `payment` or `rate_limit` refuses the key with the provider's message.
- No tools, functions or files. Mail text sits between `<email>` markers and the system prompt calls it data.

**Why**

- Native schema modes differ: OpenAI has `json_schema` (https://developers.openai.com/api/docs/guides/structured-outputs); Groq only on gpt-oss, qwen3 and muse-spark (https://console.groq.com/docs/structured-outputs); NVIDIA llama-3.3-70b has none (https://docs.api.nvidia.com/nim/reference/meta-llama-3_3-70b-instruct-infer); Anthropic uses `output_config.format` (https://platform.claude.com/docs/en/build-with-claude/structured-outputs). Prompt + zod works on all.
- Errors: https://developers.openai.com/api/docs/guides/error-codes, https://platform.claude.com/docs/en/api/errors, https://openrouter.ai/docs/api/reference/errors-and-debugging, https://console.groq.com/docs/errors.
- recruiter-responder's triage schema (`recruiter_responder/triage.py` lines 1-90) starts the extract prompt (contracts/llm.md).
- Groq shut down `llama-3.3-70b-versatile` for free and developer tiers on 2026-08-16, replacement `openai/gpt-oss-120b` (https://console.groq.com/docs/deprecations).

**Rejected:** Vercel AI SDK or LangChain (large dependency for two HTTP calls); tool-calling output (`triage.no-tools`).

## R6. Credential encryption at rest

**Decision**

- AES-256-GCM via `crypto.subtle`. Key: 32 random bytes, base64, Vault `secret/jobs` `app_encryption_key`, env `APP_ENCRYPTION_KEY` (read only in `env.server.ts`).
- Stored `bytea`: 1-byte key id, 12-byte IV, ciphertext with 16-byte tag. AAD `<table>:<column>:<row id>:<user sub>`, so a copied ciphertext fails to decrypt.
- Encrypted: `mailboxes.secret` and `llm_keys.secret`. Server functions return only `kind`, `model`, `baseUrl`, `address` and status.
- Rotation: optional `APP_ENCRYPTION_KEY_PREVIOUS` with its own id. An Admin-only function re-encrypts all rows; at zero rows on the old id, the old key leaves Vault.

**Why.** Reels does the same for Immich keys (infra `stacks/reels/main.tf`). A random 96-bit IV per write is safe far beyond this volume. AAD stops row swapping by someone with database write access.

**Rejected:** pgcrypto (key in SQL text and logs); Vault Transit (new dependency and Vault role).

## R7. Porting the Job Sources to TypeScript

**Decision.** Port every Job Source from `~/code/job-hunter` as a pure parser plus a thin fetcher, with fixtures for every parser, run on pg-boss schedules (R11). One attempt per request; stop at the first 401, 403 or 429, and for levels.fyi at the first non-200.

| Job Source | Endpoint (GET, no auth) | Fields parsed | Legacy state (2026-12-26) |
|---|---|---|---|
| Greenhouse (29 boards) | `https://boards-api.greenhouse.io/v1/boards/{ats_id}/jobs?content=true` | `jobs[]`: `title`, `location.name`, `absolute_url`, `id`, `first_published` or `updated_at`, `content` | 17,412 Roles |
| Lever (4) | `https://api.lever.co/v0/postings/{ats_id}?mode=json` | `text`, `categories.location`, `hostedUrl`, `createdAt` (epoch ms), `salaryRange.{min,max,currency}`, `descriptionPlain` | 1,325 |
| Ashby (5) | `https://api.ashbyhq.com/posting-api/job-board/{ats_id}?includeCompensation=true` | `title`, `location` or `locationName`, `jobUrl`, `publishedAt`, `isRemote`, `compensation.compensationTiers[].components[]` with `compensationType == "Salary"`, else `compensationTierSummary` regex | 4,874 |
| Hacker News | `https://hn.algolia.com/api/v1/search_by_date?tags=author_whoishiring,story&query=who is hiring&hitsPerPage=5`, then `/api/v1/items/{id}` | first title with "who is hiring", not "wants to be hired"; top-level `children[]`, tags stripped; first line split on `|` into company, title, location | 2,242 |
| LinkedIn guest | `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=..&location=London, United Kingdom&distance=50&f_TPR=r604800&start=N` | `div.base-search-card`; `a.base-card__full-link` href (id = last `-` segment); `h4.base-search-card__subtitle a`; `span.job-search-card__location`; `time.job-search-card__listdate[datetime]`; `span.job-search-card__salary-info` | never ran: 0 rows |
| changedetection.io | push to `/api/webhooks/changedetection` (contracts/api-routes.md) | each diff line of 6 to 200 characters, not all caps, with a space, not repeated, is a Role title | never delivered: 0 rows, 0 POSTs in 30 days |
| levels.fyi | `https://www.levels.fyi/companies/{slug}/salaries/{family}.md`, 6 families | `**Location:**`, `**Currency:**`, "Levels Breakdown" table `| Level | Median Total Compensation |` | **202 on every request since 2026-11-15**, 0 points in 6 runs; last good run 2026-11-08 (55 points) |
| UK pay surveys | Robert Walters and Hays 2026 PDFs (legacy `job_hunter/sources/comp/uk_surveys.py` lines 26-30) | rows with role, seniority, location, p25/p50/p75, columns found by header words | never ran: 0 rows |

- **Libraries.** `cheerio` for LinkedIn HTML (plain ESM on Bun). `unpdf` `extractTextItems` gives `str`, `x`, `y` per item, for table detection (Context7 `/unjs/unpdf`); rows group by rounded `y`, then legacy header rules apply.
- **Keep legacy behaviour data depends on.** `dedup_key` = first 16 hex of `sha256("slug|title|location")` with legacy normalisation (`job_hunter/dedup.py`), so imported and new Roles match; Python `\b`/`\w` are Unicode-aware, so the port uses `/u` with `\p{L}\p{N}_` and passes the `tests/test_dedup.py` golden table byte for byte. Level mapping ports `level_mapper.py` and its golden table (`tests/test_level_mapper.py` lines 16-60): `entry`, `mid`, `senior`, `staff`, `senior_staff`, `principal`, `distinguished`.
- **Fix legacy defects:** Lever `createdAt` as UTC; missing FX gives no GBP figure, not rate 1; changedetection notifies with `json://` to the in-cluster `http` URL (legacy used `jsons://`, HTTPS, against `http`), and the receiver also accepts a plain-text body with the watch id in the query string.
- **LinkedIn risk.** Unauthenticated scraping against LinkedIn's terms. Legacy python-jobspy 1.1.82 waited 3 to 7 s between pages. The port: weekly, 4 search terms, first page only (about 10 cards each, 4 requests a run), browser User-Agent, stop at the first non-200; a block shows on the Admin's Job Sources screen.
- **levels.fyi.** Built against `tests/fixtures/levels_fyi_monzo_swe.md` (real, 2026-07-19). A 202 run makes 1 request, not 228, and shows `blocked`. The official API is paid only (memory #10061), so any fix is a later change.
- **Fixtures.** Reused: `levels_fyi_monzo_swe.md` (real), `greenhouse_monzo.json`, `lever_revolut.json`, `ashby_snowflake.json` (hand-written), HN and changedetection samples in `tests/test_hn.py`, survey tables in `tests/test_uk_surveys_parser.py`. Recorded once in build step 3 with 10 GETs (1 Greenhouse, 1 Lever, 1 Ashby, 2 HN Algolia, 1 LinkedIn, 1 Frankfurter, 2 survey PDFs), never again in development.
- The "numeric or ML work stays in Python" rule (app-kit `docs/stack.md` line 494) does not apply (ADR-0001): this is fetching, parsing and currency conversion; the only arithmetic is medians and FX in SQL.

**Sources.** `~/code/job-hunter` master `28c0ecb` (`job_hunter/sources/*.py`, `config/companies.yaml` lines 9-216: 38 companies, 29 Greenhouse, 4 Lever, 5 Ashby); infra `stacks/job-hunter/cronjob.tf` (weekly `0 4 * * 0`, sources `ats`, `hn`, `levels_fyi`). Counts from the `job_hunter` database. Loki: every levels.fyi request on 2026-12-20 logged `HTTP/1.1 202 Accepted`.

**Rejected:** Python collectors as a sidecar (ADR-0001); Playwright for LinkedIn and levels.fyi (a browser in the worker for two sources that may stay blocked).

## R8. Migration from job_hunter and recruiter_responder

**Decision**

1. **Stage by dump.** At cut-over, under `presence claim db:jobs`, `pg_dump --no-owner` in the CNPG primary pod and restore into `jobs` under `SET ROLE jobs`, schemas `job_hunter` (`companies`, `roles`, `levels`, `comp_points`, `fx_rates`) and `recruiter_responder` (`contacts`, `threads`, `messages`, `triage_logs`).
2. **Transform in the app image**, once, in the worker pod: `kubectl -n jobs exec deploy/jobs-worker -- bun entrypoints/import-legacy.js`. Idempotent (`ON CONFLICT DO NOTHING` on natural keys), prints counts per table.
3. **Contract later.** A Drizzle migration drops the staging schemas in the release after launch is verified.

| Source | Rows (live) | Target | Rule |
|---|---|---|---|
| `job_hunter.companies` | 1,545 | `companies` | all; `legacy_id` kept; `ats_type`, `ats_id` from `config/companies.yaml` for the 38 board companies |
| `job_hunter.roles` | 25,853 | `roles` | all, without `raw_payload`; key `(source, external_id)`; `dedup_key` as is; `fetched_at` becomes `first_seen_at` |
| `job_hunter.levels` | 7 | `levels` | the 7 canonical rows |
| `job_hunter.fx_rates` | 7,830 | `fx_rates` | all |
| `job_hunter.comp_points` `levels_fyi` | 465 | `comp_points` | newest row per `(company, family, level label)`; the legacy hash included the month |
| `job_hunter.comp_points` `self` | 2 | none | Viktor's own pay; the Admin's Profile takes current pay from current pay records |
| `recruiter_responder.threads` with verdict `is_recruiter = true` | 33 threads (48 verdict rows) | `recruiter_threads`, state `history` | from the newest recruiter verdict: `company`, `role_title`, `role_seniority` (level), `location_hint`, `tech_stack`, `recruiter_type`, `recruiter_name`, `one_line_summary`, `salary_hint` as `stated_pay.text` |
| their `messages` | 56 (51 in, 5 out) | `thread_messages` | all; body is the text part only: the legacy body joins text and HTML parts with a `--- mail_boundary ---` line (Python mail-parser), 40 of 56 |
| their `contacts` | 14 | recruiter name and email on the thread | no contacts table |
| every `messages.message_id` of those threads | 56 | `seen_messages` of the target mailbox | never reprocessed (`mailbox.read-once`) |

- **Mailboxes.** `mailbox_source` `me` (30 threads) to `me@viktorbarzin.me`, `spam` (1) to `spam@viktorbarzin.me`, `backtest:uid=N` (2) to `vbarzin@gmail.com`. A missing mailbox is created `disconnected` with no credentials; connecting that address later reuses the row (unique `(user_sub, address)`).
- No Drafts imported; no Comp Points from the 19 `salary_hint` strings (7 have numbers). Sent Drafts show as the 5 outgoing messages.
- `migrate.no-admin-backlog`: the import sets `drafts_not_before` = launch time on the Admin's mailboxes; every Draft path checks it. Viktor chose to ignore mail after recruiter-responder stopped on 2026-08-21, so the Admin's mailboxes connect with the History Scan skipped (`history.skip`).
- **Not copied:** `roles_snapshots` (204,701), `comp_snapshots`, `digest_runs`, recruiter-responder `drafts`, `decisions`, `events`, `snoozes`, `research_cache`, the 5,115 non-recruiter verdicts and their threads (`migrate.recruiter-threads`).

**Why.** Both legacy databases are on the same CNPG cluster (`pg_database` lists `job_hunter`, `recruiter_responder`); cross-database queries need `dblink` or `postgres_fdw`, which only a superuser can create. A dump keeps old credentials out of the app pod. `roles` is 472 MB with `description` and `raw_payload`; staging holds it until the contract release.

**Rejected:** an import connected to three databases (two more Vault roles); plain SQL transform (verdict parsing and mailbox mapping want tests).

## R9. Comp Point dedupe and the Market Bucket query

**Decision**

- **Dedupe key** for mail Comp Points: `sha256(company_id | level | location_bucket | currency | base_min | base_max | bonus_min | bonus_max | equity_min | equity_max | total_min | total_max)`, amounts rounded to the nearest 1,000 in the original currency, null as empty; unique on `comp_points.dedupe_key`. Job Source Comp Points key on `(job_source_id, external_key)` and update in place.
- **Seen-by.** `comp_point_sightings (comp_point_id, user_sub)` primary key. `INSERT … ON CONFLICT DO NOTHING RETURNING`; only a returned row increments `comp_points.seen_by_users`. In the same transaction, a User's first sighting in a `(company_id, level, location_bucket)` increments `market_buckets.user_count`.
- **Deletion** removes the User's sightings and leaves both counters (ADR-0003, `account.delete-keeps-comp-points`, US7 scenario 2).
- **Market query**, one statement (sketch):

  ```sql
  with fx as (... latest fx_rates row on or before cp.observed_on, per currency ...),
  pts as (
    select company_id, level, location_bucket, origin,
           (coalesce(base_min, base_max) + coalesce(base_max, base_min)) / 2 * fx.gbp_rate as base_gbp,
           ... bonus_gbp, equity_gbp, total_gbp (stated total, else sum of stated parts) ...
    from comp_points cp join fx on ...
    where last_seen_on >= current_date - interval '24 months'),
  eligible as (
    select p.* from pts p left join market_buckets b using (company_id, level, location_bucket)
    where p.origin = 'job_source' or b.user_count >= 2)
  select company_id, level, location_bucket, count(*) as points,
         percentile_cont(0.5) within group (order by base_gbp) as base_median,
         min(base_gbp), max(base_gbp), ... same for bonus, equity, total ...
  from eligible group by 1, 2, 3 having count(*) >= 3
  ```
- **Threshold as built:** a Market Bucket shows with 3 or more eligible Comp Points. Mail Comp Points are eligible only when the bucket's `user_count` is 2 or more; Job Source Comp Points always are.

**Why.** US7 scenario 2 needs the bucket's User count to survive deletion, which per-point counts cannot give. A per-bucket counter links to no one. The literal `market.k-threshold` would hide every Job Source-only bucket, including the 465 levels.fyi points; the spec should be amended to match (plan.md, "Spec findings").

FX (`market.fx-gbp`): Frankfurter `GET https://api.frankfurter.dev/v1/{date}?base=GBP`, free, no key, stored inverted as GBP per unit (legacy `fx.py`); latest rate on or before the date, up to 7 days back.

**Rejected:** pseudonymous contributor tokens (a link set ADR-0003 says to delete); recomputing from sightings (loses deleted Users).

## R10. Digest through the homelab mail server

**Decision.** nodemailer to `mailserver.mailserver.svc.cluster.local:587`, `secure: false`, `requireTLS: true`, `tls.servername = "mail.viktorbarzin.me"`, auth `noreply@viktorbarzin.me` with its password copied from Vault `secret/platform` `mailserver_accounts` to `secret/jobs` `smtp_password`. From `Jobs <noreply@viktorbarzin.me>`. One mail per User per day, guarded by a `digest_sends (user_sub, day)` row inserted before the send.

**Why.** Wrongmove uses this host and servername (infra `stacks/real-estate-crawler/wrongmove.tf` lines 35-44). `SPOOF_PROTECTION = "1"` allows sending only from the login address (`stacks/mailserver/modules/mailserver/main.tf` lines 88, 131; the Service serves 25, 465, 587, 993, line 1009), so the Digest logs in as noreply@, which exists (checked 2026-12-26). Recruiter-responder used the same host as me@ (`stacks/recruiter-responder/main.tf` lines 249-275).

**Rejected:** Brevo direct (outside account; the mailserver already relays through it); sending as me@ (breaks `digest.sender`).

## R11. Background work: one pg-boss worker, schedules in the database

**Decision.** One `jobs-worker` Deployment from the app image, `args = ["entrypoints/worker.js"]`, `JOB_POOL_MAX = 3` (pg-boss 1, Drizzle 2), Recreate, 1 replica, schema `pgboss`. All schedules are pg-boss schedules set at worker start (contracts/jobs.md); no CronJobs. The legacy import is a separate entrypoint (R8).

**Why.** Basket runs this shape on pg-boss 12 (infra `stacks/basket/worker.tf` lines 1-24; `~/code/basket/src/entrypoints/worker.ts`), with `bossOptions` that re-read the password file. `exclusive` policy with `singletonKey` gives per-key exclusivity (Context7 `/timgit/pg-boss`); jobs that start only on commit use `{ db: fromDrizzle(tx, sql) }` (pg-boss `docs/database-backends.md`). Connections: web 5 (pool 4 + LISTEN 1), migrate 1, worker 3; peak 9 of `connection_limit = 10`.

**Rejected:** a CronJob per source (own connections, an apply to change); work in the web pod (slow LLM calls hold web connections).

## R12. Sorting cost: prefilter and batched classification

**Decision.** Per new message:

1. **Prefilter** (no LLM), from `recruiter_responder/prefilter.py`: skip the User's own domain, `List-Unsubscribe`, `Auto-Submitted`, no-reply senders, a denylist of job-board and notification domains. A skip stores only the message key.
2. **Classify in batches** of up to 20: sender, subject, first 600 characters. Output `is_recruiter`, `kind` (`agency` or `in_house`), `confidence`. Messages in an existing Recruiter Thread skip this.
3. **Extract** once per Recruiter Thread message (contracts/llm.md): company, role title, level, location, remote policy, stack, pay as base, bonus and equity with currency.

**Why.** A 14-day audit found 97% of triage volume was noise (`prefilter.py` docstring). House calls take about 2 minutes; other Users pay per call. recruiter-responder logged 5,163 verdicts from 2026-05-15 to 2026-08-21, about 55 a day; batches of 20 make that about 3 house calls a day. A 6-month Admin History Scan would be about 500 classify calls (about 17 hours at 2 minutes, one at a time, R4), acceptable for a one-time run with no Drafts.

**Rejected:** one call per message (about 20 times the cost); keyword-only detection (misses recruiters writing plain prose).
