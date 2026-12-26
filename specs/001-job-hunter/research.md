# Research: Job Hunter

Phase 0 for [plan.md](plan.md). Each entry is Decision, Rationale, Alternatives, with sources. Live checks made on 2026-12-26 were read-only: `psql` inside a `BEGIN READ ONLY` transaction on the CNPG primary `pg-cluster-v18-2` (namespace `dbaas`), Loki log reads, and Vault key names (no values). No Google, LLM or job-board API was called.

## R1. Gmail connect: scopes, unverified app, sync, send, revoke

**Decision**

- One Google OAuth web client, user type **External**, publishing status **In production**, unverified.
- Scopes: `openid`, `email`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.send`. Authorize with `access_type=offline`, `prompt=consent`, PKCE and a `state` row.
- Read through the Gmail REST API, not IMAP. Live reads use `users.history.list` from the stored `historyId`; on HTTP 404 the poll falls back to `users.messages.list` with `q=after:<epoch of last poll>`. The History Scan uses `users.messages.list` with `q=after:YYYY/MM/DD`, then `users.messages.get` with `format=metadata` for the prefilter (R12) and `format=full` only for the messages that pass it.
- Send with `users.messages.send`, body `{ raw, threadId }`. The raw MIME has `In-Reply-To` = the recruiter's last `Message-ID`, `References` = their `References` plus that id, and `Subject` = the thread subject with one `Re: ` prefix.
- Disconnect and account deletion `POST https://oauth2.googleapis.com/revoke` with the refresh token, form-encoded, then delete the ciphertext. A 400 (token already invalid) still deletes it.
- The app keeps a lifetime ledger of Google account ids that completed consent (`google_grant_ledger`, hashed). At 100 the Gmail button is replaced by the IMAP form with the message from the spec edge case. A callback that fails with Google's cap error shows the same message.

**Rationale**

- Scope classes, from Google's Gmail scope table (https://developers.google.com/workspace/gmail/api/auth/scopes): `gmail.send` is **sensitive**; `gmail.readonly`, `gmail.modify`, `gmail.metadata` and `https://mail.google.com/` are **restricted**. No scope reads message bodies without being restricted. `gmail.metadata` "cannot be used" with `q=` or `format=full`, so it cannot do the job.
- Method scopes, from the REST reference: `users.messages.list`, `users.threads.get` and `users.history.list` accept `gmail.readonly`; `users.messages.send` accepts `gmail.send`. So `gmail.readonly` + `gmail.send` is the smallest pair for read and send.
- IMAP with XOAUTH2 needs `https://mail.google.com/`: "The scope for IMAP, POP, and SMTP access is `https://mail.google.com/`" (https://developers.google.com/workspace/gmail/imap/xoauth2-protocol). That scope is also restricted and can permanently delete mail, so IMAP gives no scope advantage.
- Unverified in production: Google shows the unverified-app warning, and the app is "limited to 100 new users until it is verified" (https://support.google.com/cloud/answer/7454865). "The user cap applies over the entire lifetime of the project, and it cannot be reset or changed" (https://support.google.com/cloud/answer/15549945). Whether a revoked user frees a slot is not stated on 7454865, 15549945 or 13463817; "cannot be reset" reads as no, so the ledger never shrinks.
- Refresh tokens in production expire only on revocation, 6 months unused, or a password change for tokens with Gmail scopes (https://developers.google.com/identity/protocols/oauth2, "Refresh token expiration"). In **Testing** status, "Authorizations by a test user will expire seven days from the time of consent" (15549945), which would force every User to reconnect weekly. So Testing is rejected.
- Incremental sync: "A `historyId` is typically valid for at least a week, but in some rare circumstances may be valid for only a few hours", and an expired one "typically returns an `HTTP 404`" (users.history.list reference; https://developers.google.com/workspace/gmail/api/guides/sync).
- Quota per user per project is 6,000 units a minute; `history.list` costs 2, `messages.list` 5, `messages.get` 20 (60 for `full`), `messages.send` 100 (https://developers.google.com/workspace/gmail/api/reference/quota). A 5-minute poll is far below it.
- In-thread send: "The requested threadId must be specified", "The References and In-Reply-To headers must be set in compliance with the RFC 2822 standard", "The Subject headers must match" (https://developers.google.com/workspace/gmail/api/guides/threads).
- Revocation: "The token can be an access token or a refresh token", success is 200, and "Revocation removes all OAuth 2.0 scopes previously granted to a project" for that user (https://developers.google.com/identity/protocols/oauth2/web-server, "Token revocation").

**Policy risk, stated once.** Google's FAQ says "all Google Cloud projects that access restricted scopes must be submitted for verification" (https://support.google.com/cloud/answer/13463817). The "Personal use" exception covers apps "used by only a few users, all of whom are known personally to you" (https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification). An open sign-up app does not fit it. The spec's assumption (stay unverified, accept the 100 cap) works mechanically, but Google can restrict the project. The fallback for every User is IMAP with an app password, which the spec already offers, so the plan keeps Gmail behind one switch (`GMAIL_CONNECT=off` hides the button) and changes nothing else.

**Alternatives**

- IMAP + XOAUTH2 for Gmail: rejected, it needs the restricted full-mail scope and gives nothing back.
- `gmail.modify` (one scope for read and send): rejected, it is restricted and also allows label changes and trashing.
- Testing status: rejected, 7-day re-consent.
- Paid CASA assessment: out of scope (spec Assumptions, zero new spend).

## R2. IMAP and SMTP from Bun

**Decision**

- `imapflow` 2.x for IMAP and `nodemailer` 11.x for SMTP, both pinned to exact versions.
- IMAP: port 993 implicit TLS by default; any other port uses STARTTLS. Reads use `BODY.PEEK[]` only, so nothing is marked read. State per mailbox: `UIDVALIDITY` and the last UID of `INBOX`. A poll fetches `${lastUid + 1}:*` by UID; a changed `UIDVALIDITY` resets to a `SEARCH SINCE <last poll date>`. The History Scan uses `SEARCH SINCE <date>` by UID, fetches envelopes and headers for the prefilter, and full sources only for the messages that pass it.
- SMTP: 465 with `secure: true`; 587 with `secure: false, requireTLS: true`. `transport.verify()` checks the SMTP login at connect time. After a send to a non-Gmail server, the message is appended to the mailbox's `\Sent` special-use folder over IMAP.
- Connect checks both logins and reports which failed (`mailbox.imap-smtp`). One attempt each, no retry (budget rule).
- Poll every 5 minutes from a pg-boss schedule (R11), one short connection per mailbox per poll. No IDLE.
- Host guard: a user-entered host is resolved once; private, loopback, link-local and cluster ranges are refused, and the connection goes to the resolved IP with the entered name as TLS servername. `MAILBOX_HOST_ALIASES` maps `mail.viktorbarzin.me` to `mailserver.mailserver.svc.cluster.local` with servername `mail.viktorbarzin.me`, so the Admin's me@ and spam@ connect inside the cluster.

**Rationale**

- Both READMEs say: "The ES module build also runs on Bun (tested against the latest release)" (https://github.com/postalsys/imapflow, https://github.com/nodemailer/nodemailer).
- Bun's Node compatibility page lists `node:net` as "Fully implemented" and `node:tls` as missing only OCSP stapling, session events and renegotiation (https://bun.com/docs/runtime/nodejs-compat). None of those are used.
- House precedent: Wrongmove (`~/code/realestate-crawler/web`) runs `imapflow` 2.12.2 and `nodemailer` 10.6.1 on Bun in production, including STARTTLS on 587 to the mailserver Service with `servername: mail.viktorbarzin.me` (`src/server/alerts/imap-mailbox.server.ts`, `email.server.ts`; infra `stacks/real-estate-crawler/wrongmove.tf`).
- Known Bun issues: oven-sh/bun #11420 (imapflow slowness) fixed in 1.2.10; #10329 (nodemailer pooled socket) fixed in 1.1.23. The app needs Bun 1.4.3 or newer.
- imapflow: `auth: { user, pass }` or `{ user, accessToken }`; `fetch(range, query, { uid: true })`; `mailboxOpen` returns `uidValidity` (Context7 `/postalsys/imapflow`). Its docs warn: "Do not run other IMAP commands inside the loop" of `fetch`, so the reader collects UIDs first and fetches bodies in a second pass.
- IDLE holds one connection per mailbox all day and Gmail ends IMAP sessions after about 24 hours (https://developers.google.com/workspace/gmail/imap/imap-smtp). A 5-minute poll meets `mailbox.poll` and `outcome.probe-within-10min` with bounded resources.
- TripIt's mailbox links refuse private-IP hosts with a 400 (memory #15480); the same guard stops a User pointing the worker at cluster services.

**Alternatives**

- IDLE listener per mailbox: rejected, unbounded connections.
- Bun's native `Bun.connect` with a hand-written IMAP client: rejected, no maintained library.
- `emailjs-imap-client`: unmaintained.

## R3. Open sign-up and the Admin

**Decision**

- `signup_mode = "open"` on the module. The app gets `SIGNUP_MODE=open`; `@viktorbarzin/auth` then files no access request.
- `admin_user_pks = [viktor]` and `initial_user_pks = [viktor]`. The Admin is whoever is in "Job Hunter Admins" (`user.admin`). Server code checks it with `appAuth.requireAdmin(user)`. The worker, which has no request, reads `member_checks.admin` for the User's `sub` (the auth package's last answer, refreshed on every sign-in and every 15 minutes while they use the app).
- Existing homelab accounts: open mode adds only people who **enrol** through this app. A person who already has an Authentik account from another app and is in none of this app's groups gets Authentik's access-denied page. At launch the Admin adds such a person to "Job Hunter Users" in Authentik by hand (group membership is runtime state the module ignores after creation). The privacy page links to a mailto for this case.

**Rationale**

- `config.d.ts`: `signup: "request" | "open"`, "open: the provider adds people to the group". `onVerifiedProfile` files an access request only when `cfg.signup === "request"` (`node_modules/@viktorbarzin/auth/dist/app-auth.js` lines 241-280).
- `membershipFromGroups`: "admins are in the admins group" (`dist/membership.js`). `requireAdmin` re-checks with `adminRecheckMaxAgeMs`.
- `modules/authentik/app_signup/main.tf` lines 8-16: in open mode the shared social-signup flow "skips the invite-code prompt, shows the Turnstile captcha and adds the person to the group", for a new person who arrives from this app's authorize request. `existing_account_state_prefix` is "Request mode only" (module `variables.tf`). No stack uses open mode yet (`git grep signup_mode stacks/`), so Job Hunter is the first caller.
- `admin_user_pks` is authoritative, so exactly one Admin holds (`access.single-admin`).

**Alternatives**

- Extend `modules/authentik/app_signup` so the existing-account policy works in open mode: the right fix, but a module change with its own review. Not needed for launch, since strangers enrol fresh.
- An `ADMIN_SUB` env var: rejected, a second source of truth next to the Authentik group.

## R4. House model: claude-agent-service no-tools mode

**Decision**

- The Admin's LLM back end is the OpenAI-compatible adapter (R5) pointed at `http://claude-agent-restricted.claude-agent.svc.cluster.local:8080/v1/chat/completions`, with `Authorization: Bearer <CLAUDE_AGENT_TOKEN>` and body `{ model, messages, no_tools: true }`.
- Models: `haiku` for classify and extract, `sonnet` for Follow-up Replies and Company Research.
- Client timeout 900 s. HTTP 503 with `{error:"execution failed"}` (busy queue, timeout, CLI error) is a transient failure: the job ends and the next poll retries. HTTP 401 stops the run like a User's key (R5).
- One house call at a time from Job Hunter: the worker holds a semaphore of 1 around the house back end, so the History Scan never fills the shared queue.
- `CLAUDE_AGENT_TOKEN` is a copy of Vault `secret/claude-agent-service` `api_bearer_token` in `secret/job-hunter-web` `claude_agent_token`, as Basket and Wrongmove do.

**Rationale**

- `~/code/claude-agent-service/app/main.py` line 168: `no_tools: bool = False` on `ChatCompletionsRequest`; line 862 routes to `_no_tools_completion`. `app/no_tools.py`: the CLI runs with `--tools ""`, `--strict-mcp-config`, `--disable-slash-commands`, in an empty scratch directory, no auto-approve. That meets `triage.no-tools`.
- Models: `SUPPORTED_MODELS` = haiku, sonnet, opus (+ legacy ids), `DEFAULT_MODEL = "sonnet"`, `OPENAI_COMPAT_TIMEOUT_SECONDS = 900`, `OPENAI_COMPAT_BUDGET_USD = 2.0` (main.py lines 93-107). Extra request fields are ignored (`model_config = {"extra": "allow"}`), so `response_format` would be silently dropped; R5 does not rely on it.
- Restricted pod: no Vault token, no git-crypt key, no RBAC (infra `stacks/claude-agent-service/restricted.tf` lines 1-21); recruiter-responder was already a caller.
- ADR-0002: about 2 minutes per call, all callers in one queue.

**Alternatives**

- Main `claude-agent` pod: rejected, it holds Viktor's rights and recruiter mail is untrusted.
- Anthropic API key for the Admin: rejected, new spend.

## R5. LLM adapter and JSON extraction

**Decision**

- One interface, `complete({ system, user, maxTokens }) -> text`, with two back ends:
  - **openai-compatible**: `POST {baseUrl}/chat/completions`, `Authorization: Bearer`, `{ model, messages, temperature: 0, max_tokens }`. The house model is this back end plus `no_tools: true`.
  - **anthropic**: `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`, `{ model, system, messages, max_tokens, temperature: 0 }`.
- Structured output is portable: the prompt carries the JSON shape and says "Respond with one JSON object only"; the adapter strips code fences, `JSON.parse`s, and validates with zod. On a parse or schema failure it sends one retry that quotes the validation error. A second failure ends that item as `extract_failed` and the thread still appears with the fields it has.
- No native `response_format` or `output_config`.
- Error classes, decided from the HTTP status and body:

  | Class | When | Effect |
  |---|---|---|
  | `auth` | 401, 403 | stop the User's run, show the error (`llm.stop-on-auth-error`) |
  | `payment` | 402; 429 with code `insufficient_quota`, `credit_balance_exhausted`, `*_spend_limit_exceeded`; Anthropic 429 `enforced_spend_limit_reached`; Anthropic 400 whose message names "usage limits" | stop the run |
  | `rate_limit` | any other 429 | stop the run (the spec stops on rate limits too) |
  | `transient` | 5xx, 529, timeout, network error | end this item; next run retries |
  | `bad_output` | 2xx with unparseable JSON after the retry | mark the item |

- The key check before saving (`llm.user-key`) is one call: the system prompt asks for `{"ok":true}`; any `auth`, `payment` or `rate_limit` error refuses the key with the provider's message.
- No call passes tools, functions or files. Mail text goes in the user message between `<email>` markers, and the system prompt says its contents are data. Output is only parsed fields or Draft text that a User reads before Approval.

**Rationale**

- OpenAI Chat Completions supports `response_format: {type: "json_schema"}` (https://developers.openai.com/api/docs/guides/structured-outputs), but Groq supports `json_schema` only on gpt-oss, qwen3 and muse-spark models and gives llama models JSON Object Mode, which "may not match your schema" (https://console.groq.com/docs/structured-outputs). NVIDIA's hosted llama-3.3-70b reference lists no `response_format` (https://docs.api.nvidia.com/nim/reference/meta-llama-3_3-70b-instruct-infer). claude-agent-service ignores the field. Prompt + zod works on all of them.
- Anthropic structured outputs are stable under `output_config.format` (https://platform.claude.com/docs/en/build-with-claude/structured-outputs), but using them on one back end only would give two code paths for no gain at this volume.
- Error sources: https://developers.openai.com/api/docs/guides/error-codes ("Retrying billing, spend, or quota errors won't restore API access"), https://platform.claude.com/docs/en/api/errors (402 `billing_error`), https://openrouter.ai/docs/api/reference/errors-and-debugging (402 insufficient credits), https://console.groq.com/docs/errors.
- recruiter-responder's triage used `json_object` on llama-swap with a schema in the prompt (`recruiter_responder/triage.py` lines 1-90); that schema is the start of the extract prompt (contracts/llm.md).
- Note for the Settings help text: Groq shut down `llama-3.3-70b-versatile` for free and developer tiers on 2026-08-16, replacement `openai/gpt-oss-120b` (https://console.groq.com/docs/deprecations).

**Alternatives**

- Vercel AI SDK or LangChain: rejected, a large dependency for two HTTP calls, and its structured-output helpers lean on native modes the free providers lack.
- Tool-calling for structured output: rejected by `triage.no-tools`.

## R6. Credential encryption at rest

**Decision**

- AES-256-GCM through Web Crypto (`crypto.subtle`, built into Bun). Key: 32 random bytes, base64, Vault `secret/job-hunter-web` `app_encryption_key`, env `APP_ENCRYPTION_KEY` (read only in `env.server.ts`).
- Stored value (`bytea`): 1 byte key id, 12-byte random IV, ciphertext with the 16-byte tag. Additional authenticated data: `<table>:<column>:<row id>:<user sub>`, so a ciphertext copied to another row or User fails to decrypt.
- Encrypted columns: `mailboxes.secret` (IMAP/SMTP password or Google refresh token) and `llm_keys.secret`. Nothing ever returns them to the browser; server functions return only `kind`, `model`, `baseUrl`, `address` and status.
- Rotation: optional `APP_ENCRYPTION_KEY_PREVIOUS` with its own key id. Decrypt picks the key by id; encrypt always uses the current one. An Admin-only server function re-encrypts every row with the current key in one pass; after it reports zero rows on the old id, the previous key is removed from Vault.

**Rationale**

- Reels does the same with `app_encryption_key` for Immich keys (infra `stacks/reels/main.tf` comments), so the Vault and ExternalSecret shape is known.
- GCM with a random 96-bit IV per write is safe for far more writes than this app makes; AAD binding stops row swapping by anyone with database write access only.

**Alternatives**

- pgcrypto in SQL: rejected, the key would travel in SQL text and logs.
- Vault Transit per call: rejected, a new dependency and a Vault role for the pod for each poll.

## R7. Porting the Job Sources to TypeScript

**Decision.** Port every Job Source from `~/code/job-hunter` as a pure parser plus a thin fetcher, with recorded fixtures for every parser. Collection runs in the worker on pg-boss schedules (R11). Each fetcher makes one attempt per request and stops the run at the first 401, 403 or 429, and for levels.fyi at the first non-200.

| Job Source | Endpoints (GET, no auth) | Parsing | Legacy state (live, 2026-12-26) |
|---|---|---|---|
| Greenhouse (29 boards) | `https://boards-api.greenhouse.io/v1/boards/{ats_id}/jobs?content=true` | `jobs[]`: `title`, `location.name`, `absolute_url`, `id`, `first_published` or `updated_at`, `content` | 17,412 Roles |
| Lever (4) | `https://api.lever.co/v0/postings/{ats_id}?mode=json` | `text`, `categories.location`, `hostedUrl`, `createdAt` (epoch ms), `salaryRange.{min,max,currency}`, `descriptionPlain` | 1,325 |
| Ashby (5) | `https://api.ashbyhq.com/posting-api/job-board/{ats_id}?includeCompensation=true` | `title`, `location` or `locationName`, `jobUrl`, `publishedAt`, `isRemote`, `compensation.compensationTiers[].components[]` with `compensationType == "Salary"`, else the `compensationTierSummary` regex | 4,874 |
| Hacker News | `https://hn.algolia.com/api/v1/search_by_date?tags=author_whoishiring,story&query=who is hiring&hitsPerPage=5`, then `/api/v1/items/{id}` | first hit whose title has "who is hiring" and not "wants to be hired"; top-level `children[]`; tags stripped; first line split on `|` into company, title, location | 2,242 |
| LinkedIn guest | `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=..&location=London, United Kingdom&distance=50&f_TPR=r604800&start=N` | `div.base-search-card`; `a.base-card__full-link` href (id = last `-` segment); `h4.base-search-card__subtitle a`; `span.job-search-card__location`; `time.job-search-card__listdate[datetime]`; `span.job-search-card__salary-info` | never ran: 0 rows |
| changedetection.io | push: watch notification to `/api/webhooks/changedetection` (contracts/api-routes.md) | each diff line of 6 to 200 characters, not all caps, with a space, not repeated, is a Role title | never delivered: 0 rows, 0 POSTs in 30 days |
| levels.fyi | `https://www.levels.fyi/companies/{slug}/salaries/{family}.md`, 6 families | `**Location:**`, `**Currency:**`, the "Levels Breakdown" table of `| Level | Median Total Compensation |` | **202 on every request since 2026-11-15**, 0 points in 6 runs; last good run 2026-11-08 (55 points) |
| UK pay surveys | Robert Walters and Hays 2026 PDF URLs (legacy `job_hunter/sources/comp/uk_surveys.py` lines 26-30) | table rows with role, seniority, location, p25/p50/p75 columns found by header words | never ran: 0 rows |

- **Libraries.** HTML: `cheerio` (LinkedIn cards; Bun runs it as plain ESM). PDF: `unpdf` `extractTextItems`, which gives `str`, `x`, `y` per text item, "the API to use when you need coordinates … e.g. to detect tables" (Context7 `/unjs/unpdf`). Rows are items grouped by rounded `y`, then the legacy header rules apply.
- **Keep legacy behaviour where data depends on it.** Role `dedup_key` = first 16 hex of `sha256("slug|title|location")` with the legacy normalisation (`job_hunter/dedup.py`), so imported Roles and new Roles match. Python `\b` and `\w` are Unicode-aware; the TS port uses `/u` regexes with `\p{L}\p{N}_` classes, and the golden table from `tests/test_dedup.py` must pass byte for byte. Level mapping ports `level_mapper.py` rules and its golden table (`tests/test_level_mapper.py` lines 16-60): `entry`, `mid`, `senior`, `staff`, `senior_staff`, `principal`, `distinguished`.
- **Fix known legacy defects in the port:** Lever `createdAt` as UTC; the missing-FX fallback of rate 1 becomes "no GBP figure"; the changedetection notification uses `json://` to the in-cluster `http` URL (legacy used `jsons://`, which is HTTPS, against an `http` URL), and the receiver also accepts a plain-text body with the watch id in the query string, so an unescaped quote in a diff cannot break it.
- **LinkedIn risk.** The guest endpoint is unauthenticated scraping against LinkedIn's terms. The legacy client (python-jobspy 1.1.82) waited 3 to 7 s between pages. The port runs weekly, 4 search terms, first page only (about 10 cards each, 4 requests a run), a browser User-Agent, and stops the run at the first non-200. A block shows on the Admin's Job Sources screen and costs nothing else.
- **levels.fyi.** The source is ported against the recorded fixture `tests/fixtures/levels_fyi_monzo_swe.md` (a real page from 2026-07-19). Live, it stops at the first non-200, so a 202 run makes 1 request, not 228, and the Job Source shows `blocked`. Memory #10061 records that the official API is paid only, so a fix (if any) is a later change.
- **Fixtures.** Reuse: `levels_fyi_monzo_swe.md` (real), `greenhouse_monzo.json`, `lever_revolut.json`, `ashby_snowflake.json` (hand-written), HN and changedetection samples in `tests/test_hn.py`, survey tables in `tests/test_uk_surveys_parser.py`. Record once, during build step 3, with a counted budget: 1 Greenhouse, 1 Lever, 1 Ashby board, 2 HN Algolia calls, 1 LinkedIn page, 1 Frankfurter call, 2 survey PDFs (10 GETs in all), then never again in development.
- **The "numeric or ML work stays in Python" rule** (app-kit `docs/stack.md` line 494) does not apply: ADR-0001 records that this work is HTTP fetching, HTML and PDF parsing, and currency conversion. The only arithmetic is medians and FX multiplication in SQL.

**Rationale.** Inventory from a read of `~/code/job-hunter` master `28c0ecb` (`job_hunter/sources/*.py`, `config/companies.yaml` lines 9-216: 38 companies, 29 Greenhouse, 4 Lever, 5 Ashby) and infra `stacks/job-hunter/cronjob.tf` (weekly `0 4 * * 0`, sources `ats`, `hn`, `levels_fyi` only). Live counts from the `job_hunter` database. levels.fyi status from Loki: every request on 2026-12-20 logged `HTTP/1.1 202 Accepted`.

**Alternatives.** Keep the Python collectors as a sidecar: rejected by ADR-0001. Playwright for LinkedIn and levels.fyi: rejected, a browser in the worker for two sources that may stay blocked.

## R8. Migration from job_hunter and recruiter_responder

**Decision**

1. **Stage by dump.** At cut-over an operator with `presence claim db:job_hunter_web` runs, inside the CNPG primary pod, `pg_dump --no-owner` of the needed tables and `psql` restore into the `job_hunter_web` database under `SET ROLE job_hunter_web`, so the copies sit in schemas `job_hunter` and `recruiter_responder` there, owned by the app role. Tables:
   - from `job_hunter`: `companies`, `roles`, `levels`, `comp_points`, `fx_rates`;
   - from `recruiter_responder`: `contacts`, `threads`, `messages`, `triage_logs`.
2. **Transform in the app image.** A bundled entrypoint, run once inside the worker pod, which already has the database credentials: `kubectl -n job-hunter-web exec deploy/job-hunter-web-worker -- bun entrypoints/import-legacy.js`. It is idempotent: every insert is `ON CONFLICT DO NOTHING` on the natural keys below, and it prints counts per table.
3. **Contract later.** The staging schemas are dropped by a Drizzle migration in the release after launch is verified.

**What is copied** (spec `migrate.*`):

| Source | Rows (live) | Target | Rule |
|---|---|---|---|
| `job_hunter.companies` | 1,545 | `companies` | all; `legacy_id` kept; `ats_type`, `ats_id` from `config/companies.yaml` for the 38 board companies |
| `job_hunter.roles` | 25,853 | `roles` | all, without `raw_payload`; key `(source, external_id)`; `dedup_key` copied as is; `fetched_at` becomes `first_seen_at` |
| `job_hunter.levels` | 7 | `levels` | the 7 canonical rows |
| `job_hunter.fx_rates` | 7,830 | `fx_rates` | all |
| `job_hunter.comp_points` `levels_fyi` | 465 | `comp_points` | collapsed to the newest row per `(company, family, level label)`, because the legacy hash included the month and made one row per month |
| `job_hunter.comp_points` `self` | 2 | none | Viktor's own pay; the Admin's Profile takes current pay from current pay records (spec Assumptions) |
| `recruiter_responder.threads` with a triage verdict `is_recruiter = true` | 33 threads (48 verdict rows) | `recruiter_threads`, state `history` | fields from the newest recruiter verdict: `company`, `role_title`, `role_seniority` (level), `location_hint`, `tech_stack`, `recruiter_type`, `recruiter_name`, `one_line_summary`, `salary_hint` as `stated_pay.text` |
| their `messages` | 56 (51 in, 5 out) | `thread_messages` | all |
| their `contacts` | 14 | recruiter name and email on the thread | no contacts table |
| every `messages.message_id` of those threads | 56 | `seen_messages` of the target mailbox | so a later poll or History Scan never reprocesses them (`mailbox.read-once`) |

- **Mailbox mapping.** `mailbox_source` `me` (30 threads) maps to the Admin's `me@viktorbarzin.me` mailbox, `spam` (1) to `spam@viktorbarzin.me`, and `backtest:uid=N` (2) to `vbarzin@gmail.com`. If the Admin has not connected a mailbox with that address yet, the import creates it with status `disconnected` and no credentials; connecting the same address later reuses the row (unique `(user_sub, address)`).
- **No Drafts are imported** and no Comp Points are derived from the 19 `salary_hint` strings (7 have numbers). Drafts that were sent show as the 5 outgoing messages.
- **No admin backlog** (`migrate.no-admin-backlog`): the import sets `drafts_not_before` = launch time on the Admin's mailboxes. Every Draft path checks it.
- **No Admin History Scan.** Viktor chose to ignore the mail that arrived after recruiter-responder stopped on 2026-08-21, so the Admin's mailboxes connect with the History Scan skipped (`history.skip`, `migrate.no-admin-backlog`).
- **Not copied:** `roles_snapshots` (204,701), `comp_snapshots`, `digest_runs`, recruiter-responder `drafts`, `decisions`, `events`, `snoozes`, `research_cache`, the 5,115 non-recruiter verdicts and their threads (`migrate.recruiter-threads`).

**Rationale.** Both legacy databases are on the same CNPG cluster as the new one (live: `pg_database` lists `job_hunter`, `recruiter_responder`). Cross-database queries need `dblink` or `postgres_fdw`, which only a superuser can create. A dump into staging schemas keeps old credentials out of the app pod, and the transform stays typed TS with tests against a fixture dump. `roles` is 472 MB with `description` and `raw_payload`; the staging copy holds both until the contract release, and the import leaves `raw_payload` behind.

**Alternatives.** An import that connects to all three databases: rejected, the app would need two more Vault roles. Plain SQL transform: rejected, the verdict parsing and mailbox mapping want tests.

## R9. Comp Point dedupe and the Market Bucket query

**Decision**

- **Dedupe key** for a Comp Point from recruiter mail: `sha256(company_id | level | location_bucket | currency | base_min | base_max | bonus_min | bonus_max | equity_min | equity_max | total_min | total_max)`, each amount rounded to the nearest 1,000 in the original currency, null as empty. Unique index on `comp_points.dedupe_key`. A Job Source Comp Point is keyed by `(job_source_id, external_key)` and updated in place, never one row per run.
- **Seen-by.** `comp_point_sightings (comp_point_id, user_sub)` primary key. Recording a sighting is `INSERT … ON CONFLICT DO NOTHING RETURNING`; only a returned row increments `comp_points.seen_by_users`. In the same transaction, if this User had no earlier sighting on any Comp Point of that `(company_id, level, location_bucket)`, `market_buckets.user_count` for that bucket is incremented.
- **Deletion** deletes the User's sightings and leaves `seen_by_users` and `market_buckets.user_count` alone (ADR-0003, `account.delete-keeps-comp-points`, US7 scenario 2).
- **Market query**, one SQL statement:

  ```sql
  with fx as (... latest fx_rates row on or before cp.observed_on, per currency ...),
  pts as (
    select cp.company_id, cp.level, cp.location_bucket, cp.origin,
           (coalesce(cp.base_min, cp.base_max) + coalesce(cp.base_max, cp.base_min)) / 2 * fx.gbp_rate as base_gbp,
           ... bonus_gbp, equity_gbp, total_gbp (stated total, else the sum of stated parts) ...
    from comp_points cp join fx on ...
    where cp.last_seen_on >= current_date - interval '24 months'
  ),
  eligible as (
    select p.* from pts p
    left join market_buckets b using (company_id, level, location_bucket)
    where p.origin = 'job_source' or b.user_count >= 2
  )
  select company_id, level, location_bucket, count(*) as points,
         percentile_cont(0.5) within group (order by base_gbp) as base_median,
         min(base_gbp), max(base_gbp), ... same for bonus, equity, total ...
  from eligible group by 1, 2, 3 having count(*) >= 3
  ```

- **Threshold rule as built:** a Market Bucket shows when it has 3 or more eligible Comp Points. Comp Points from recruiter mail are eligible only when the bucket's `user_count` is 2 or more. Comp Points from Job Sources are always eligible.

**Rationale.** ADR-0003 keeps a per-point count, but US7 scenario 2 needs the **bucket's** User count to survive deletion, and a per-point count cannot give distinct Users across points (User A on two points and User B on one is 2 Users, not 3). A per-bucket counter updated when a User first enters the bucket gives exactly that and holds no link to anyone. The literal `market.k-threshold` ("3 or more Comp Points from 2 or more distinct Users") would hide every bucket made only of Job Source data, since those have no Users; that would hide all 465 migrated levels.fyi points and contradict `market.pooled-buckets`. The rule above keeps the privacy guarantee for User data and shows public data. The spec should be amended to match (summary in plan.md, "Spec findings").

FX at the Comp Point's date (`market.fx-gbp`): Frankfurter `GET https://api.frankfurter.dev/v1/{date}?base=GBP`, free, no key, stored inverted as GBP per unit (legacy `fx.py`). Lookup takes the latest rate on or before the date, up to 7 days back.

**Alternatives.** Pseudonymous contributor tokens on sightings: rejected, they keep a link set that ADR-0003 says to delete. Recompute counts from sightings: rejected, it loses deleted Users.

## R10. Digest through the homelab mail server

**Decision.** nodemailer to `mailserver.mailserver.svc.cluster.local:587`, `secure: false`, `requireTLS: true`, `tls.servername = "mail.viktorbarzin.me"`, auth `noreply@viktorbarzin.me` with its own password copied from Vault `secret/platform` `mailserver_accounts` into `secret/job-hunter-web` `smtp_password`. From `Job Hunter <noreply@viktorbarzin.me>`. One mail per User per day, guarded by `digest_sends (user_sub, day)` primary key inserted before the send.

**Rationale.** Wrongmove uses exactly this host, port and servername (infra `stacks/real-estate-crawler/wrongmove.tf` lines 35-44), and the mailserver Service exists for in-cluster clients on 25, 465, 587, 993 (`stacks/mailserver/modules/mailserver/main.tf` line 1009). The mailserver runs with `SPOOF_PROTECTION = "1"`: "lets an account send only from its own address" (same file line 88 and 131), so the Digest must log in as noreply@ itself. The account `noreply@viktorbarzin.me` exists (key list of `mailserver_accounts`, checked 2026-12-26). Recruiter-responder used `mailserver.mailserver.svc.cluster.local:587` as me@ (`stacks/recruiter-responder/main.tf` lines 249-275).

**Alternatives.** Brevo direct: an outside account, and the mailserver already relays through it. Sending as me@: breaks `digest.sender`.

## R11. Background work: one pg-boss worker, schedules in the database

**Decision.** One `job-hunter-web-worker` Deployment from the app image, `args = ["entrypoints/worker.js"]`, `JOB_POOL_MAX = 3` (pg-boss 1, Drizzle 2), Recreate, 1 replica, schema `pgboss`. Every schedule is a pg-boss schedule set at worker start (contracts/jobs.md); no Kubernetes CronJob. The legacy import is a separate bundled entrypoint run once (R8).

**Rationale.** Basket runs this shape in production (infra `stacks/basket/worker.tf` lines 1-24; `~/code/basket/src/entrypoints/worker.ts`; Basket research R1 and R2) on pg-boss 12, including `bossOptions` that re-read the password file. pg-boss policies give per-key exclusivity: `exclusive` "Only allows 1 job to be queued or active. Can be extended with `singletonKey`" (Context7 `/timgit/pg-boss`, queues.md). Jobs that must start only if a write commits are sent with `{ db: fromDrizzle(tx, sql) }` inside the transaction (pg-boss `docs/database-backends.md`).

Connection budget: web 5 (pool 4 + LISTEN 1), migrate init 1, worker 3; peak 9 of `connection_limit = 10`.

**Alternatives.** CronJobs per source: each needs its own connection share and an apply to change. Work inside the web pod: a slow LLM call would hold web connections.

## R12. Sorting cost: prefilter and batched classification

**Decision.** Three steps per new message:

1. **Prefilter** (no LLM), ported from `recruiter_responder/prefilter.py`: skip the User's own domain, `List-Unsubscribe`, `Auto-Submitted`, no-reply local parts, a denylist of job-board and notification domains. A skipped message stores only its message key.
2. **Classify in batches**: up to 20 messages per call, each as sender, subject and the first 600 characters of text. Output per message: `is_recruiter`, `kind` (`agency` or `in_house`), `confidence`. Messages in an existing Recruiter Thread skip this step.
3. **Extract** once per Recruiter Thread message (contracts/llm.md): company, role title, level, location, remote policy, stack, pay split into base, bonus and equity with currency.

**Rationale.** recruiter-responder measured 97% of triage volume as noise in a 14-day audit (`prefilter.py` docstring). The Admin's house calls take about 2 minutes each (ADR-0002), and other Users pay per call on their own key. recruiter-responder logged 5,163 verdicts between 2026-05-15 and 2026-08-21 for me@ and spam@, about 55 a day; batching 20 makes that about 3 house calls a day for classification. A 6-month Admin History Scan is then roughly 500 classify calls (about 17 hours at 2 minutes, one at a time, R4), which is acceptable for a one-time run that makes no Drafts.

**Alternatives.** One call per message: about 20 times the cost. Keyword-only detection: misses recruiters who write plain prose, which is the case the LLM was added for.
