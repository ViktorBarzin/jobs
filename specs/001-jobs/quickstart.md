# Quickstart: validating Jobs

Checks that prove each requirement. Contracts: [server-functions](contracts/server-functions.md), [api-routes](contracts/api-routes.md), [jobs](contracts/jobs.md), [llm](contracts/llm.md). Tables: [data-model.md](data-model.md).

## Live-call budget

Development and CI make **zero** calls to Google, LLM providers, job boards, Frankfurter, levels.fyi, LinkedIn or survey sites. `NODE_ENV=test` with `FAKE_EXTERNALS=fixtures` (refused under any other `NODE_ENV`) wires fakes into the web server and the worker:

| External | Fake | Fixtures |
|---|---|---|
| LLM (all three back ends) | `fixture-llm.server.ts`, by `purpose` and input hash; unknown input fails | `src/server/llm/__fixtures__/` |
| Gmail API, Google token and revoke | `fixture-google.server.ts` | JSON with real REST field names (R1) |
| IMAP | `fixture-imap.server.ts` (`MailReader` over `.eml`) | `src/server/mail/__fixtures__/*.eml`: 12 recruiter mails (agency, in-house, LinkedIn mirror, USD band, total only, base only, no band, injected instructions), 20 noise mails |
| SMTP | `fixture-smtp.server.ts` records MIME; a flag refuses the next send | none |
| Job boards, HN, LinkedIn, levels.fyi, surveys, Frankfurter, changedetection | `fixture-http.server.ts`, URL to file; unmapped URL throws | `~/code/job-hunter/tests/fixtures/`, the 10 recordings of R7, hand-written changedetection responses |

The only planned live traffic before launch was the build step 3 recording: 10 GETs (R7).

## Setup

```sh
cd ~/code/jobs
PATH=/usr/local/bin:$PATH                       # Bun 1.4.3+
docker run -d --name jh-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:18
export TEST_DATABASE_URL=postgres://postgres:dev@127.0.0.1:5433/postgres
bun install
bun run check && bun run build && bun run typecheck
TEST_DATABASE_URL=$TEST_DATABASE_URL bun run test
TEST_DATABASE_URL=$TEST_DATABASE_URL bun run test:e2e
```

A run with skipped tests is not done. To click through by hand:

```sh
export DATABASE_URL=$TEST_DATABASE_URL
bun run build && bun run migrate
NODE_ENV=test FAKE_EXTERNALS=fixtures DEV_USER=viktor PORT=3100 bun .output/server/index.mjs &
NODE_ENV=test FAKE_EXTERNALS=fixtures JOB_POOL_MAX=3 bun .output/entrypoints/worker.js &
```

The dev user is a member and the Admin. Non-admin scenarios seed a second `sub` with `member_checks.admin = false` and a test session (`@viktorbarzin/auth/testing`).

## Scenarios

"bun" is a `bun test` file under `src/`; "e2e" is Playwright against the built server.

### Q1. Probe Reply within one poll (US1)

IDs: `triage.recruiter-detect`, `triage.extract-fields`, `mailbox.poll`, `outcome.probe-within-10min`, `draft.probe-asks-open`, `draft.probe-model-written`, `draft.probe-refusals`, `draft.probe-template`, `draft.topics-placeholder`.
- e2e: non-admin User with an LLM Key and IMAP mailbox; drop `agency-band-gbp.eml`; run `mailbox.poll` once. Expect one "Waiting" thread with company, role, level, location and band; the Draft is the model's Probe Reply (fixture), opening with the recruiter's first name and asking only the Probe Topics the mail left open; no yes or no.
- bun: the probe request carries the first name, template, Probe Topics, Brief and mail and none of the Profile; a model text with a link, an email address or a phone number is written once more, then the filled template is the Draft (US1 scenario 14).

### Q2. Send, edit, ignore (US1 scenarios 2 to 4)

IDs: `draft.approval-required`, `draft.approve-edit-ignore`, `draft.send-in-thread`, `outcome.approve-in-one-tap`, `outcome.zero-unapproved-sends`.
- e2e at 390 px and 1280 px: Send records one message from the mailbox address with `In-Reply-To` = the recruiter's `Message-ID`, `References` ending with it, `Subject: Re: <subject>`; thread `replied`. Edit then send records the edited text. Ignore records nothing; the thread leaves "Waiting".
- bun: two concurrent approvals of one Draft give one `draft.send` job and one message. Grep: only `approveDraft` sets `state = 'sending'`.
- bun (Gmail): `users.messages.send` with `threadId` and the same headers.

### Q3. Follow-up order (US1 scenarios 5, 6, 9 to 11)

IDs: `draft.followup-order`, `draft.chase-topics`, `draft.deflect-pay-ask`, `market.dedupe-bands`, `outcome.comp-point-rate`.
- bun, Floor 200k, after a sent Probe Reply: `answer-under-floor.eml` (GBP 120-140k base), `answer-over-floor.eml` (total 250-300k), `answer-usd.eml` (USD 300-350k base), `answer-no-number.eml`. Expect `ask_package` (chasing the unanswered Probe Topics), `call` (chasing), `ask_package`, `ask_band`; one Comp Point per answer with numbers, original currency kept.
- bun, the ladder: after the sent `ask_package`, `answer-package-partial.eml` (base only again) gives `ask_flex`; after that is sent, `answer-no-room.eml` (no number) gives `decline`; neither chases. After a sent `ask_package` on `answer-usd`, `answer-no-number.eml` gives `call` at the fixture FX rate, with no second chase.
- bun: `answer-asks-pay.eml` asks for the User's pay; the Follow-up request has the deflect rule and the Draft states no number.

### Q4. No User numbers in any Draft (US1 scenario 7)

IDs: `draft.no-user-numbers`, `profile.floor-private`, `outcome.no-user-numbers-leaked`, `draft.formal-style`.
- bun: 12 recruiter fixtures through Probe and all three Follow-up variants; fake LLM replies leak "£180k" and the Floor; current pay 150,000, Floor 200,000. Expect zero stored Drafts with a money amount absent from the recruiter text or a number within 5% of 150,000 or 200,000; leaking replies regenerated, then replaced by fixed text. The Follow-up request body never holds "150", "200" or the Floor. No banned phrase from contracts/llm.md.

### Q5. Sign-up, privacy, mailboxes (US2)

IDs: `access.open-signup`, `access.privacy-page`, `mailbox.google-oauth`, `mailbox.imap-smtp`, `mailbox.encrypted-credentials`, `history.*`, `llm.no-key-no-mail`, `outcome.connect-under-3min`.
- e2e (`SIGNUP_MODE=open`, mock Authentik): a new person lands on the privacy page, then Profile; no `/pending`.
- e2e Gmail: `/api/mailboxes/google/start` 302s with exactly `openid email …gmail.readonly …gmail.send`, `access_type=offline`, `prompt=consent`, S256; the callback marks the mailbox connected and queues `history.scan`. Missing `gmail.send` ends at `?gmail=scopes` with a recorded revoke.
- e2e IMAP: a wrong SMTP password shows "SMTP login failed" and saves nothing; host `10.0.0.5` or `localhost` is refused before connecting.
- bun: `mailboxes.secret` and `llm_keys.secret` are not plain; a ciphertext moved to another row fails to decrypt; no server function returns either.
- bun: History Scan, default 3 months, mails 2, 20, 80 and 120 days old: Comp Points for the first three, a Draft only for the 2-day one, nothing for 120.
- e2e: no LLM Key, Inbox links to Settings; `mailbox.poll-all` queues nothing for them.
- e2e: sign-up to "History Scan running" under 3 minutes with fakes (live check L4).

### Q6. Read once, store only recruiter mail

IDs: `mailbox.read-once`, `mailbox.recruiter-only-storage`, edge case "read twice after a restart".
- bun: poll twice and kill the worker mid-batch once. Each message decided once; `seen_messages` holds every key; `thread_messages` only recruiter ones; no text column holds subject or body of the 20 noise mails.
- bun: two mails from one recruiter about one role, 3 days apart, no reply headers: one thread.

### Q7. LLM errors stop the run

IDs: `llm.stop-on-auth-error`, `llm.user-key`.
- bun: 401 on the first classify of a 5-message batch: 1 LLM call, 0 messages seen, `llm_keys.last_error_class = 'auth'`, Inbox shows it, next poll retries. Same for 402, OpenAI 429 `insufficient_quota`, Anthropic 400 "usage limits". A 503 defers the item and the run goes on.
- e2e: `saveLlmKey` with a refused key shows the provider's message and stores nothing.

### Q8. No tools, untrusted mail

IDs: `triage.no-tools`, `llm.admin-house-model`.
- bun: no `tools`, `functions` or `tool_choice` in any back end's request; house request has `no_tools: true` and model `haiku` or `sonnet`.
- bun: `injected-instructions.eml` yields parsed fields and a Draft that passes the guard; no extra job queued.
- bun: the Admin (no `llm_keys` row) gets the house back end; a non-admin without a key gets `null`.

### Q9. Market (US3)

IDs: `market.pooled-buckets`, `market.k-threshold` (R9), `market.dedupe-bands`, `market.fx-gbp`, `access.own-data-only`.
- bun, company X, senior, london: 3 recruiter-mail points from User A only: hidden. Same band from User B: 3 points, `seen_by_users = 2`, `user_count = 2`: shown with median and range of base, bonus, equity, total in GBP. Same band from User C: `seen_by_users = 3`. 3 levels.fyi points alone: shown. 3 levels.fyi points plus 1 User point from 1 User: shown with 3 points.
- bun: a USD point dated 2026-03-02 uses that date's fixture rate.
- bun: `getMarket` returns no field from `recruiter_threads`, `thread_messages` or `user_sub`.

### Q10. Roles (US4)

IDs: `jobs.sources`, `jobs.shared-catalogue`, `jobs.dedupe`, `jobs.rank-by-profile`, `jobs.add-company`.
- bun: each parser matches its fixture; ported golden tables (dedup, level mapper, location, levels.fyi) pass unchanged.
- bun: a Role in Greenhouse and HN with the same normalised company, title and location appears once in `listJobs`.
- e2e: Profile `senior`, `london` sees London senior Roles first, with company, title, location, remote policy, pay when known, `apply_url` link.
- e2e: add `https://boards.greenhouse.io/examplecorp`, run `collect.ats`: Roles appear for a second User. An unsupported URL is refused with the supported boards.
- bun: `collect.levels_fyi` against a 202 fake: 1 request, `blocked`.

### Q11. Digest (US5)

IDs: `digest.daily`, `digest.skip-empty`, `digest.opt-out`, `digest.sender`.
- bun: 1 waiting Draft and 12 new matching Roles: one mail from `noreply@viktorbarzin.me` with the Draft and 10 Roles linking into the app; a second `digest.send` that day sends nothing. Nothing for a User with neither, or with the Digest off. A mailbox in `error` appears in the next Digest only.

### Q12. Company Research (US6)

IDs: `research.on-demand`, `research.cache-24h`.
- bun: two requests 1 hour apart: 1 LLM call, second `cached: true`; at 25 hours a new call. The Admin uses the house back end.

### Q13. Account deletion (US7)

IDs: `account.delete`, `account.delete-keeps-comp-points`, `mailbox.disconnect`.
- bun: a User with Gmail and IMAP mailboxes, threads, Drafts, a key, a Profile and 2 Comp Points (one shared) deletes their account. Expect one Google revoke with that refresh token; no row with their `sub` in any `user_sub` table, `member_checks` or `auth_user`; both Comp Points kept with unchanged `seen_by_users`; `market_buckets.user_count` unchanged; a shown Market Bucket still shows.

### Q14. Admin and isolation

IDs: `access.single-admin`, `access.own-data-only`.
- bun: every server function taking an id, called as User B with User A's ids: 404. A non-admin calling any `admin*` function: 403.

### Q15. Legacy import

IDs: `migrate.job-hunter-data`, `migrate.recruiter-threads`, `migrate.no-admin-backlog`.
- bun: restore `src/server/legacy/__fixtures__/legacy.sql` (3 companies, 5 Roles, 7 levels, 10 FX rows, levels.fyi rows across 2 months, 1 `self` row, 2 recruiter threads, 1 non-recruiter thread) and import twice. Second run inserts 0 rows; levels.fyi 1 row per company, family and level; no `self` row; 2 Recruiter Threads in state `history`, newest verdict's fields, no Drafts, message ids in `seen_messages`; no non-recruiter thread; `disconnected` mailboxes for addresses the Admin has not connected; `drafts_not_before` = import time on the Admin's mailboxes. A later poll of a pre-launch recruiter mail makes no Draft.

## Live launch checks (build steps 15 and 16)

Run by the agent, read-only unless stated.

| # | Check | Command or action | Pass |
|---|---|---|---|
| L1 | Pods | `kubectl -n jobs get deploy,pods` | web and worker Ready, image = the X.Y.Z the build released for the pushed commit (its vX.Y.Z tag) |
| L2 | Page | Playwright as Viktor (`homelab browser as viktor --format playwright`) at https://jobs.viktorbarzin.me, screenshot under `~/.local/share/chat-images/<date>/` | Inbox renders, no console errors |
| L3 | Import counts | `kubectl -n dbaas exec pg-cluster-v18-2 -c postgres -- psql -d jobs -c "select ..."`, read-only transaction | Roles 25,853 or more; companies 1,545; fx_rates 7,830 or more; recruiter threads 33; drafts 0 |
| L4 | Admin mailboxes | Viktor connects me@ and spam@ (IMAP, mail.viktorbarzin.me) | both `connected`; first poll logged; no Draft for pre-launch mail |
| L5 | Admin probe | test recruiter-style mail from vbarzin@gmail.com to me@ | Probe Reply within 10 minutes |
| L6 | Collection | `adminJobSources` after the first 04:00 UTC run | `collect.ats` ok, at least 7,100 Roles upserted (legacy weekly 7,100 to 7,600), 5 boards `not_found` |
| L7 | Digest | next 07:00 Europe/London | one mail to Viktor from noreply@ |
| L8 | Retirement | `kubectl -n job-hunter get deploy,cronjob`; `kubectl -n recruiter-responder get deploy` | 0 replicas, CronJobs suspended |
| L9 | Gmail path | a test Google account of Viktor's (not vbarzin@) connects Gmail, one test mail, one approved reply | reply in that Gmail thread; ledger count 1 |
| L10 | Spend | Viktor's billing pages unchanged; Jobs holds no paid key | `outcome.zero-new-spend` |
