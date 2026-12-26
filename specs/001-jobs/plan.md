# Implementation Plan: Jobs

**Branch**: `001-jobs` (work lands on `master` from worktrees) | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-jobs/spec.md`, vocabulary from `GLOSSARY.md`, reasons from `docs/adr/0001`-`0003`.

## Summary

One TanStack Start app on Bun, `jobs`, served at `https://jobs.viktorbarzin.me` with open sign-up, replaces the Python services job-hunter and recruiter-responder. The web pod serves the Inbox, Roles, Market and Settings screens through server functions. One pg-boss worker from the same image polls Connected Mailboxes every 5 minutes (Gmail REST API with `gmail.readonly` + `gmail.send`, or IMAP and SMTP through imapflow and nodemailer), sorts mail with a deterministic prefilter and batched LLM calls, extracts fields and Comp Points, makes Drafts, sends only approved Drafts in the same mail thread, collects Roles and Comp Points from the ported Job Sources, and sends the daily Digest from noreply@. Every LLM call goes through one adapter with OpenAI-compatible and Anthropic back ends and no tools; the Admin's calls go to claude-agent-service's restricted pod in no-tools mode. Mailbox credentials and LLM Keys are AES-256-GCM encrypted with a key from Vault. At launch a one-off import copies job-hunter's Roles, companies, levels, FX rates and Comp Points and recruiter-responder's 33 confirmed Recruiter Threads, and both Python services are switched off. Research: [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.4.3 or newer (`packageManager` in package.json; on the devvm use `/usr/local/bin/bun`).

**Primary Dependencies**: from the template: `@tanstack/react-start` 1.169.1 (pinned), `@tanstack/react-router`, `@tanstack/react-query`, `drizzle-orm` 0.45, `better-auth` 1.7.7 through `@viktorbarzin/auth` 1.1.1, `@viktorbarzin/{log,runtime,metrics,pg,realtime,telemetry}`, zod 4, Tailwind 4, radix-ui. Added: `pg-boss` 12 (worker and schedules, research R11), `imapflow` 2.x and `nodemailer` 11.x (R2), `cheerio` (LinkedIn cards, R7), `unpdf` (survey PDFs, R7), `mailparser` (MIME to text for IMAP and Gmail raw). All pinned to exact versions.

**Storage**: database `jobs` on the shared CNPG cluster (`pg-cluster-v18`), role `jobs`, password from Vault static role `pg-jobs`, `connection_limit = 10`. Schemas `public` (app, [data-model.md](data-model.md)) and `pgboss`. No Bucket, no volume.

**Testing**: `bun test` (unit and DB tests with `TEST_DATABASE_URL`), Playwright e2e against the built server, every external API behind a fixture-backed fake (`FAKE_EXTERNALS=fixtures`, test only). Live-call budget in development: zero, after one counted recording of 10 GETs ([quickstart.md](quickstart.md)).

**Target Platform**: the homelab Kubernetes cluster through infra `modules/kubernetes/tanstack_app`, plus one worker Deployment in the same namespace. Not Cloud: Cloud apps have no open sign-up (spec Assumptions).

**Project Type**: web application (one repo, one image, two processes).

**Performance Goals**: a recruiter mail has a Probe Reply waiting within 10 minutes (`outcome.probe-within-10min`): poll at most 5 minutes, classify and extract 2 house calls of about 2 minutes each for the Admin, Probe Reply needs no LLM call. Sign-up to a running History Scan under 3 minutes (`outcome.connect-under-3min`).

**Constraints**: zero new spend (`outcome.zero-new-spend`); no tools in any LLM call (`triage.no-tools`); one attempt per external call per run and stop at the first 401, 403 or 429; Google's lifetime cap of 100 Gmail Users for an unverified app; connection budget 9 of 10 (web 5, migrate 1, worker 3); one house-model call at a time.

**Scale/Scope**: up to 100 Gmail Users plus any number of IMAP Users; 38 board companies and about 26,000 Roles at launch; 465 levels.fyi Comp Points collapsed to one per company, family and level; 33 migrated Recruiter Threads; screens: Privacy, Onboarding, Inbox, Thread, Roles, Market, Settings (Profile, LLM Key, Mailboxes, Account), Admin (Usage, Job Sources).

## Constitution Check

*Gate before Phase 0 and again after Phase 1. Source: `.specify/memory/constitution.md` 1.0.0.*

| Principle | Before research | After design | Evidence |
|---|---|---|---|
| One default stack, shared plumbing in packages | Pass | Pass | TanStack Start on Bun, Drizzle, `@viktorbarzin/*`; added libraries are TS and run on Bun (research R2, R7); no Python (ADR-0001, R7). |
| Server-only code stays in `*.server.ts` | Pass | Pass | Database, crypto, mail, LLM and source code live in `src/server/**/*.server.ts`; pure parsers that touch nothing (dedup, level mapper, Comp Point maths) are plain `.ts` modules imported only by server code; e2e in Chromium after each step catches a leak. |
| Server functions for the UI, `/api` routes for everyone else | Pass with one justified deviation | Same | UI uses server functions (contracts/server-functions.md). Google connect and callback are `/api` routes because they are browser redirects. The changedetection webhook is an `/api` route with zod but cannot use `appAuth.handleApi`: its caller has no Authentik identity (Complexity Tracking). |
| Every change is additive across one deploy | Pass | Pass | First release. The `items` drop ships with the first release while the app has no users (AGENTS.md, "Replacing the example"). The legacy staging schemas are dropped one release after launch (R8). |
| Writes notify inside their transaction | Pass | Pass | Every write, web or worker, calls `realtime.publishInTx` in its transaction: a User's data to their `sub`, Roles and Market to `null`. Jobs that depend on a write are sent with pg-boss `{ db: fromDrizzle(tx, sql) }` (R11). |
| One codebase for Cloud and the infra path | Pass | Pass | Only `env.server.ts` reads `process.env` (worker included); all state in Postgres. The app targets the infra path only, which the spec requires. |

## Design reference

The UI follows the Tide mock, `docs/design/tide/index.html` (open with `#inbox`, `#roles`, `#market`): a navy navigation rail, a light split-pane Inbox, Manrope for headings and DM Sans for text, a blue Send. Its conventions are part of the design: the Draft above a solid Send/Edit/Ignore bar on the phone with a one-line Comp summary above it, one card per Market Bucket on the phone, filters in a sheet on phone Roles, money as "£182k", the Floor hidden behind "Show my Floor" with no line or relation before the reveal, a 3-item checklist under each Draft that re-checks while editing and holds Send, and Undo plus Next Draft after Send. `docs/design/BRIEF.md` is the brief it was built to.

## Project Structure

### Documentation (this feature)

```text
specs/001-jobs/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   ├── server-functions.md
│   ├── api-routes.md
│   ├── jobs.md
│   └── llm.md
├── checklists/requirements.md
└── tasks.md             # Phase 2, /speckit-tasks
```

### Source code (repository root)

```text
src/
├── app.config.ts
├── start.ts                         # `known` /api paths
├── entrypoints/
│   ├── migrate.ts                   # template
│   ├── worker.ts                    # pg-boss worker (R11)
│   └── import-legacy.ts             # one-off legacy import (R8)
├── lib/
│   ├── query-keys.ts
│   └── levels.ts                    # canonical levels, client-safe
├── routes/
│   ├── __root.tsx, index.tsx        # Inbox (waiting first)
│   ├── privacy.tsx, onboarding.tsx, goodbye.tsx
│   ├── inbox/$threadId.tsx
│   ├── jobs.tsx, market.tsx
│   ├── settings/{profile,llm,mailboxes,account}.tsx
│   ├── admin/{index,sources}.tsx    # template admin/requests.tsx removed (open mode)
│   └── api/
│       ├── auth/*, events.ts        # template
│       ├── mailboxes/google/{start,callback}.ts
│       └── webhooks/changedetection.ts
└── server/
    ├── env.server.ts, auth.server.ts, db.server.ts, realtime.server.ts   # template
    ├── db/schema.server.ts
    ├── crypto.server.ts             # R6
    ├── llm/{adapter,openai,anthropic,house,json,errors,prompts}.server.ts
    ├── mail/{gmail,imap,smtp,mime,hosts,prefilter,threading,reader}.server.ts
    ├── triage/{classify,extract}.server.ts
    ├── drafts/{probe,followup,guard,send,reconcile}.server.ts
    ├── comp/{points,market,fx}.server.ts, comp/amounts.ts
    ├── sources/{ats,hn,linkedin,levels-fyi,uk-surveys,changedetection}.server.ts
    ├── sources/{dedup,level-mapper,location}.ts    # ported pure code + golden tables
    ├── digest/digest.server.ts
    ├── research/research.server.ts
    ├── account/delete.server.ts
    ├── legacy/import.server.ts
    ├── jobs/{queues,worker,schedules}.server.ts
    ├── fakes/fixture-{llm,google,imap,smtp,http}.server.ts   # test-only wiring
    └── *.functions.ts               # profile, llm-key, mailboxes, inbox, jobs, market, admin, account
```

Fixtures sit beside their code in `__fixtures__/` directories. Tests are `*.test.ts` beside the code (template convention) and `e2e/*.spec.ts`.

**Structure Decision**: the template's single project. One image; `build:entrypoints` bundles `migrate.ts`, `worker.ts` and `import-legacy.ts`.

## Build sequence

Each step lands on `master` through `homelab work start <topic>` and `homelab work land --verify-cmd "bun run check && bun run build && bun run typecheck && bun run test && bun run test:e2e"`, and ends in the state named in its last column. Until step 15 both Deployments run at 0 replicas, so a landed step deploys an image nobody serves.

| # | Step | Verifiable end state |
|---|---|---|
| 1 | **Infra skeleton** (checklist below, items 1 to 8), both Deployments `replicas = 0`. The Google OAuth client (item 9) is made by the agent any time before step 8. | dbaas, vault and `stacks/jobs` applied by CI; `kubectl -n jobs get deploy` shows web and worker at 0/0; Authentik app "Jobs" exists; a push of the template builds and the deploy step sets the image. |
| 2 | **Schema and plumbing**: all tables of data-model.md in two generates (new tables, then the `items` drop); `crypto.server.ts`; `query-keys.ts`; replace the example in the e2e plumbing tests; worker entrypoint that starts pg-boss with no queues; fixture fakes and `FAKE_EXTERNALS`. | Migrations apply on a fresh database; template auth, realtime and cloud tests pass against the new Inbox page; crypto round-trip and AAD-swap tests pass. |
| 3 | **Job Source parsers**: ATS, HN, LinkedIn, levels.fyi, UK surveys, changedetection lines, FX; dedup, level mapper, location ported with their golden tables; record the 10 fixtures (research R7, the only live calls before launch). | Every parser test passes against fixtures; dedup golden table matches byte for byte. |
| 4 | **Collection and Roles screen**: `collect.*` and `fx.refresh` jobs with `job_source_runs`; Roles list with ranking and dedupe; `addCompany`; Admin Job Sources screen. | Quickstart Q10 passes; worker run against fakes fills Roles. |
| 5 | **Profile, privacy, onboarding, LLM Key**: adapter with three back ends, error classes, key check, `llm_usage`. | Quickstart Q7 (key part), Q8 pass; e2e onboarding reaches Inbox with the "needs an LLM Key" message. |
| 6 | **IMAP connect and polling**: host guard, both logins checked, poll, prefilter, batched classify, extract, threading, Probe Reply, numbers guard. | Quickstart Q1, Q5 (IMAP part), Q6, Q7 pass. |
| 7 | **Approval and send**: `approveDraft`, `draft.send` over SMTP with Sent append, `draft.reconcile`, Follow-up Replies by Floor. | Quickstart Q2, Q3, Q4 pass. |
| 8 | **Gmail**: `/api/mailboxes/google/{start,callback}`, Gmail reader (history and fallback), Gmail send in thread, revoke on disconnect, grant ledger and the 100 cap. | Quickstart Q2 (Gmail part) and Q5 (Gmail part) pass. |
| 9 | **History Scan** for both mailbox kinds with resumable cursor and the 14-day Draft rule. | Quickstart Q5 (History part) passes, including a worker restart mid-scan. |
| 10 | **Comp Points and Market**: sightings, bucket counter, Market query, screen. | Quickstart Q9 passes. |
| 11 | **Company Research** with 24-hour cache. | Quickstart Q12 passes. |
| 12 | **Digest** through SMTP. | Quickstart Q11 passes. |
| 13 | **Account deletion** and the Admin usage screen. | Quickstart Q13, Q14 pass. |
| 14 | **Legacy import** entrypoint against the fixture dump; `adminSyncChangedetection`; `adminRekeyCredentials`. | Quickstart Q15 passes; the import is idempotent. |
| 15 | **Go live**: set both Deployments to `replicas = 1` in `stacks/jobs`; seed remaining Vault keys; Viktor signs in once (creates the Admin's `member_checks` row). | Quickstart L1, L2; a fresh test sign-up through Google reaches the privacy page with no approval step. |
| 16 | **Cut-over**: `presence claim db:jobs --purpose "Jobs legacy import"`; dump and restore the staging schemas (research R8); run `import-legacy`; Viktor connects me@ and spam@ with no History Scan (`migrate.no-admin-backlog`); `adminSyncChangedetection`; retire Python (checklist item 11). | Quickstart L3 to L8, then L9 and L10. |
| 17 | **Contract release** after L1 to L10 pass: a migration drops schemas `job_hunter` and `recruiter_responder` from `jobs`. | `\dn` in `jobs` lists `public` and `pgboss` only. |

## Infra checklist

Paths are in `~/code/infra` unless noted. Steps 1 to 8 and 10 are Terraform commits on infra `master`, applied by CI; each is checked on the live resource afterwards.

1. **Database**: `jobs = { connection_limit = 10 }` in `local.app_databases`, `stacks/dbaas/modules/dbaas/app_databases.tf`, with a comment naming the app and its worker.
2. **Vault role**: in `stacks/vault/app_db_roles.tf`, `jobs = { username = "jobs", rotation_schedule = "9 10 * * TUE", rotation_window = 3600 }`; add `10:09 pg-jobs (app_db_roles.tf; the app and its worker)` to the slot table in `stacks/vault/main.tf` (10:09 is free).
3. **Vault KV** `secret/jobs`, seeded by hand from stdin, never as arguments:

   | Key | Value |
   |---|---|
   | `better_auth_secret` | `openssl rand -base64 48` |
   | `oidc_client_id` | `jobs` |
   | `app_encryption_key` | `openssl rand -base64 32` (R6) |
   | `google_client_id`, `google_client_secret` | from item 9 |
   | `claude_agent_token` | copy of `secret/claude-agent-service` `api_bearer_token` (R4) |
   | `smtp_password` | copy of the `noreply@viktorbarzin.me` entry of `secret/platform` `mailserver_accounts` (R10) |
   | `cdio_webhook_token` | `openssl rand -hex 32` |
   | `cdio_api_key` | copy of `secret/job-hunter` `cdio_api_key` |

   All are infra-only secrets (none is typed by a person), so they stay in Vault alone. The comment in `main.tf` lists each copy and its source, so a rotation of the source is copied again.
4. **Stack** `stacks/jobs/`: `terragrunt.hcl` (copy `stacks/basket`), `authentik.tf` (provider and `data "authentik_user" "viktor"`), `telemetry.tf` (copy `stacks/basket` or `stacks/tasks`), `main.tf`:

   ```hcl
   module "app" {
     source           = "../../modules/kubernetes/tanstack_app"
     name             = "jobs"
     display_name     = "Jobs"
     host             = "jobs.viktorbarzin.me"
     tier             = local.tiers.aux
     restart_group    = "3-user-facing"
     replicas         = 0 # 1 at build step 15
     image            = "ghcr.io/viktorbarzin/jobs"
     image_tag        = var.image_tag
     postgresql_host  = var.postgresql_host
     tls_secret_name  = var.tls_secret_name
     kube_config_path = var.kube_config_path
     signup_mode      = "open"
     initial_user_pks = [data.authentik_user.viktor.id]
     admin_user_pks   = [data.authentik_user.viktor.id]
     ingress_from_namespaces = ["traefik", "changedetection"]
     app_secret_env = {
       APP_ENCRYPTION_KEY   = "app_encryption_key"
       GOOGLE_CLIENT_ID     = "google_client_id"
       GOOGLE_CLIENT_SECRET = "google_client_secret"
       CLAUDE_AGENT_TOKEN   = "claude_agent_token"
       SMTP_PASSWORD        = "smtp_password"
       CDIO_WEBHOOK_TOKEN   = "cdio_webhook_token"
       CDIO_API_KEY         = "cdio_api_key"
     }
     extra_env = concat([
       { name = "CLAUDE_AGENT_URL", value = "http://claude-agent-restricted.claude-agent.svc.cluster.local:8080" },
       { name = "SMTP_HOST", value = "mailserver.mailserver.svc.cluster.local" },
       { name = "SMTP_PORT", value = "587" },
       { name = "SMTP_TLS_SERVERNAME", value = "mail.viktorbarzin.me" },
       { name = "SMTP_USER", value = "noreply@viktorbarzin.me" },
       { name = "MAILBOX_HOST_ALIASES", value = "mail.viktorbarzin.me=mailserver.mailserver.svc.cluster.local" },
       { name = "CDIO_BASE_URL", value = "http://changedetection.changedetection.svc.cluster.local" },
     ], local.telemetry_env)
     secret_env = local.telemetry_secret_env
     ingress = {
       homepage_description = "Recruiter replies, job boards and pooled pay data"
       homepage_icon        = "mdi-briefcase-search"
       homepage_group       = "Finance & Personal"
     }
   }
   ```

   The host override is supported: `variable "host"` in `modules/kubernetes/tanstack_app/variables.tf` ("Full hostname … Passed to ingress_factory as full_host"); the module builds `PUBLIC_ORIGINS` and the Authentik redirect URI from it, and the ingress carries the `cloudflare.viktorbarzin.me/dns-type = proxied` annotation that makes the record. `jobs.viktorbarzin.me` is free (Traefik answers 404 for it today).
5. **Worker** `stacks/jobs/worker.tf`, modelled on `stacks/basket/worker.tf`: `kubernetes_deployment_v1.worker` named `jobs-worker`, `replicas = 0` until step 15, Recreate, `args = ["entrypoints/worker.js"]`, env `DATABASE_URL` (`module.app.database_url`), `DATABASE_PASSWORD_FILE`, `NODE_ENV=production`, `JOB_POOL_MAX=3`, the same `extra_env`, every `app_secret_env` key from the `jobs-secrets` Secret, `SENTRY_DSN` from `jobs-errors` (optional), the `jobs-db-creds` password mounted as a directory, reloader annotation on `jobs-secrets,jobs-errors`, `termination_grace_period_seconds = 75`, requests `50m`/`256Mi`, limit `768Mi` (PDF parsing), `wait_for_rollout = false`, the same lifecycle `ignore_changes` as basket. The legacy import runs inside this pod with `kubectl exec` at step 16 (R8), so no Job resource is added.
6. **Apply order**: dbaas, vault, then `stacks/jobs` (CI on push). Check: `psql -c '\l jobs'`, `vault read static-creds/pg-jobs` returns a username, `kubectl -n jobs get externalsecret` all Ready.
7. **CI onboarding**: from a throwaway HTTPS clone of `viktor/jobs` (the working clone uses an SSH remote, which the script does not read):

   ```sh
   scripts/offinfra-onboard jobs --clone <https-clone> --visibility public \
     --namespace jobs --deploy "jobs=migrate,jobs" --keep-workflows
   ```

   The repo is public (Forgejo API answers 200 without auth), so no ghcr pull secret.
8. **Woodpecker**: add the printed repo id to the `woodpecker_api_token` list in `ci_repo_secrets` (`stacks/woodpecker/main.tf`) and `"<id>" = "jobs"` to `ci_deploy_repos` (`stacks/woodpecker/repo-accounts.tf`); apply from the main checkout. In the app repo, `.woodpecker/deploy.yml` gains `kubectl -n jobs set image deployment/jobs-worker worker=ghcr.io/viktorbarzin/jobs:${IMAGE_TAG}` and its `rollout status`, after the web rollout.
9. **Google Cloud OAuth client**, made by the agent through the cluster browser's signed-in profile (`homelab browser run <script.js> --shared-context`, the persistent profile with Viktor's Google session). The support email is the signed-in account's own address; confirm with Viktor before saving it, because it is a personal detail sent to Google:
   1. https://console.cloud.google.com, create project "jobs" (no organisation).
   2. APIs and Services, Library: enable **Gmail API**.
   3. Google Auth Platform, Branding: app name "Jobs", support email, home page `https://jobs.viktorbarzin.me`, privacy policy `https://jobs.viktorbarzin.me/privacy`, authorised domain `viktorbarzin.me` (verify it in Search Console if the console asks).
   4. Audience: user type **External**; Publish app, so the status is **In production**. Do not submit for verification.
   5. Data access: add `openid`, `.../auth/userinfo.email`, `.../auth/gmail.readonly`, `.../auth/gmail.send`.
   6. Clients, Create client, **Web application**, authorised redirect URI `https://jobs.viktorbarzin.me/api/mailboxes/google/callback`.
   7. Hand the client id and secret to the agent through a private secret card; the agent writes them to `secret/jobs`.
10. **Go live** (build step 15): `replicas = 1` for both Deployments in `stacks/jobs`.
11. **Retire Python** (build step 16, `migrate.retire-python`): in `stacks/job-hunter` set the Deployment to `replicas = 0` and `suspend = true` on `job-hunter-refresh` and `job-hunter-alert`; in `stacks/recruiter-responder` keep 0 replicas and suspend any CronJob. Namespaces, databases and Vault entries stay until a later cleanup. The Grafana dashboard `job-hunter.json` keeps reading the frozen `job_hunter` database; its title gains "(frozen at launch)".

## Spec findings from research

Research showed these parts of the first spec draft did not hold. spec.md was amended on 2026-12-26 to match the right-hand column (`history.skip`, `mailbox.gmail-cap`, reworded `mailbox.google-oauth`, `market.k-threshold`, `migrate.job-hunter-data`).

| Requirement | Finding | What the plan does |
|---|---|---|
| `market.k-threshold` vs `market.pooled-buckets` | Job Source Comp Points have no Users, so "3 or more Comp Points from 2 or more distinct Users" hides every bucket made of levels.fyi or survey data, including all 465 migrated points. | The 2-User rule applies to Comp Points from recruiter mail; Job Source points always count; a bucket shows at 3 eligible points (research R9). |
| `jobs.sources`, `outcome.jobs-parity` | levels.fyi answers HTTP 202 to every request since 2026-11-15 (0 points in 6 weekly runs). LinkedIn, UK surveys and changedetection never produced a row in production. | All are ported and tested on fixtures; levels.fyi stops after 1 request and shows `blocked`. Parity for those four is 0 Roles, which job-hunter also had. |
| Assumption "Google app stays unverified", `mailbox.google-oauth` | Mechanically right: warning screen, 100 new Users per project for life, no reset, normal refresh-token life in production. Google's policy also says every project using restricted scopes "must be submitted for verification", and the personal-use exception does not fit open sign-up. The warning screen also means two Google screens, not one. | Gmail sits behind `GMAIL_CONNECT`; IMAP with an app password is always offered (research R1). |
| `access.open-signup` | Open mode admits people who enrol through this app. A person who already has a homelab Authentik account and is in none of Jobs's groups sees Authentik's access-denied page. | The Admin adds such accounts to "Jobs Users" in Authentik; the privacy page says how to ask (research R3). |
| `migrate.job-hunter-data` | job-hunter's Comp Points include 2 rows with source `self`, Viktor's own pay. Its levels.fyi rows repeat monthly because the legacy key includes the month. | `self` rows are not pooled; levels.fyi rows are collapsed to the newest per company, family and level (research R8). |
| US7 scenario 2 ("their Market Buckets keep their User counts") with ADR-0003 | A per-point seen-by count cannot give distinct Users across a bucket. | A per-bucket counter, `market_buckets.user_count`, kept on deletion (research R9). |

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| `/api/webhooks/changedetection` checks a shared bearer token, not `appAuth.handleApi` | changedetection.io sends a fixed header and cannot get an Authentik JWT | An Authentik service account would need a token refresh inside changedetection, which it cannot do |
| A worker Deployment beside the web pod (AGENTS.md: ask the infra owner before adding connections) | Polling, LLM calls of up to 15 minutes and collection must not hold web connections | Running jobs in the web pod; Viktor approves this plan as infra owner, and the budget is 9 of 10 |
| Two staging schemas live in `jobs` between cut-over and the contract release | The import must read legacy data without old credentials in the app pod | Connecting to three databases needs two more Vault roles in the app (research R8) |
