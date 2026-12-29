# Implementation Plan: Jobs

**Branch**: `001-jobs` (work lands on `master` from worktrees) | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md) | **Research**: [research.md](research.md)

## Summary

One TanStack Start app on Bun, `jobs`, at `https://jobs.viktorbarzin.me` with open sign-up, replaces the Python services job-hunter and recruiter-responder. The web pod serves Inbox, Roles, Market and Settings through server functions. A pg-boss worker from the same image polls Connected Mailboxes every 5 minutes (Gmail REST with `gmail.readonly` + `gmail.send`, or IMAP and SMTP), sorts mail with a prefilter and batched LLM calls, makes Drafts, sends only approved Drafts in the same thread, collects Roles and Comp Points from the Job Sources, and sends the daily Digest from noreply@. Every LLM call goes through one adapter with no tools; the Admin's calls go to claude-agent-service's restricted pod. Mailbox credentials and LLM Keys are AES-256-GCM encrypted with a key from Vault. A one-off import copies job-hunter's data and recruiter-responder's 33 confirmed Recruiter Threads.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.4.3 or newer (on the devvm, `/usr/local/bin/bun`).

**Primary Dependencies**: template: `@tanstack/react-start` 1.169.1 (pinned), `@tanstack/react-router`, `@tanstack/react-query`, `drizzle-orm` 0.45, `better-auth` 1.7.7 through `@viktorbarzin/auth` 1.1.1, `@viktorbarzin/{log,runtime,metrics,pg,realtime,telemetry}`, zod 4, Tailwind 4, radix-ui. Added, pinned exact: `pg-boss` 12 (R11), `imapflow` 2.x and `nodemailer` 11.x (R2), `cheerio` and `unpdf` (R7), `mailparser`.

**Storage**: database `jobs` on CNPG `pg-cluster-v18`, role `jobs`, Vault static role `pg-jobs`, `connection_limit = 10`. Schemas `public` ([data-model.md](data-model.md)) and `pgboss`. No Bucket, no volume.

**Testing**: `bun test` with `TEST_DATABASE_URL`, Playwright e2e against the built server, every external API behind a fixture fake (`FAKE_EXTERNALS=fixtures`, test only). Live calls in development: zero, after one recording of 10 GETs ([quickstart.md](quickstart.md)).

**Target Platform**: homelab Kubernetes through infra `modules/kubernetes/tanstack_app`, plus one worker Deployment. Not Cloud: Cloud apps have no open sign-up.

**Project Type**: web application (one repo, one image, two processes).

**Performance Goals**: Probe Reply waiting within 10 minutes (`outcome.probe-within-10min`): poll at most 5 minutes, 2 house calls of about 2 minutes for the Admin, no LLM call for the Probe Reply. Sign-up to a running History Scan under 3 minutes (`outcome.connect-under-3min`).

**Constraints**: zero new spend; no tools in any LLM call (`triage.no-tools`); one attempt per external call per run, stop at the first 401, 403 or 429; 100 Gmail Users for life on an unverified Google app; connections 9 of 10 (web 5, migrate 1, worker 3); one house-model call at a time.

**Scale/Scope**: up to 100 Gmail Users plus any number of IMAP Users; 38 board companies and about 26,000 Roles at launch; 465 levels.fyi Comp Points collapsed to one per company, family and level; 33 migrated Recruiter Threads.

## Constitution Check

*Source: `.specify/memory/constitution.md` 1.0.0.*

| Principle | Before research | After design | Evidence |
|---|---|---|---|
| One default stack, shared plumbing in packages | Pass | Pass | TanStack Start on Bun, Drizzle, `@viktorbarzin/*`; added libraries are TS on Bun (R2, R7); no Python (ADR-0001). |
| Server-only code stays in `*.server.ts` | Pass | Pass | Database, crypto, mail, LLM and source code in `src/server/**/*.server.ts`; pure parsers are plain `.ts` imported only by server code; e2e in Chromium catches a leak. |
| Server functions for the UI, `/api` routes for everyone else | Pass with one justified deviation | Same | Google connect and callback are `/api` routes (browser redirects). The changedetection webhook cannot use `appAuth.handleApi`: its caller has no Authentik identity (Complexity Tracking). |
| Every change is additive across one deploy | Pass | Pass | The `items` drop ships in the first release, before users. Legacy staging schemas drop one release after launch (R8). |
| Writes notify inside their transaction | Pass | Pass | Every write calls `realtime.publishInTx`: User data to their `sub`, Roles and Market to `null`. Dependent jobs use pg-boss `{ db: fromDrizzle(tx, sql) }` (R11). |
| One codebase for Cloud and the infra path | Pass | Pass | Only `env.server.ts` reads `process.env`; all state in Postgres. |

## Design reference

The UI follows the Tide mock, `docs/design/tide/index.html` (`#inbox`, `#roles`, `#market`), built to `docs/design/BRIEF.md`: a split-pane Inbox. Since 2026-12-28 the look (colours, Geist font, light and dark mode) and the App shell (sidebar on a desk, tab bar on a phone) come from the shared `@viktorbarzin/ui` library, in place of Tide's navy rail, Manrope and DM Sans. On the phone: the Draft above a Send/Edit/Ignore bar with a one-line Comp summary, one card per Market Bucket, Roles filters in a sheet. Money as "£182k"; the Floor hidden behind "Show my Floor"; a 3-item checklist under each Draft that holds Send; Undo plus Next Draft after Send.

## Project structure

Docs: `specs/001-jobs/` holds spec, plan, research, data-model, quickstart, `contracts/` and `checklists/`.

```text
src/
├── start.ts                      # `known` /api paths
├── entrypoints/{migrate,worker,import-legacy}.ts
├── lib/{query-keys,levels}.ts
├── routes/                       # index (Inbox), inbox/$threadId, roles, market, privacy,
│   │                             # onboarding, goodbye, pending, settings/*, admin/*
│   └── api/{auth/*,events,roles}.ts, api/mailboxes/google/{start,callback}.ts, api/webhooks/
└── server/
    ├── env, auth, db, realtime, crypto (.server.ts), db/schema.server.ts
    ├── llm/ mail/ triage/ drafts/ comp/ sources/ digest/ research/ account/ legacy/ jobs/
    ├── fakes/fixture-{llm,google,imap,smtp,http}.server.ts   # test only
    └── *.functions.ts
```

Fixtures sit in `__fixtures__/` beside their code; tests are `*.test.ts` beside the code and `e2e/*.spec.ts`. One image; `build:entrypoints` bundles the three entrypoints.

## Build sequence

Each step lands through `homelab work land --verify-cmd "bun run check && bun run build && bun run typecheck && bun run test && bun run test:e2e"`. Steps 1 to 15 and the retirement in 16 are done (app commit 239603d; infra 27c2d5ffb, 57601dd02, 4a6df7ad5).

| # | Step | Verifiable end state |
|---|---|---|
| 1 | Infra skeleton, both Deployments at 0 replicas | stacks applied; web and worker 0/0; Authentik app "Jobs"; template image builds and deploys |
| 2 | Schema, crypto, query keys, worker with no queues, fixture fakes | migrations apply fresh; template tests pass; crypto round-trip and AAD-swap tests pass |
| 3 | Job Source parsers, ported dedup, level mapper, location; record the 10 fixtures (R7) | parser tests pass; dedup golden table matches byte for byte |
| 4 | Collection, Roles screen, `addCompany`, Admin Job Sources | Q10 |
| 5 | Profile, privacy, onboarding, LLM Key adapter and `llm_usage` | Q7 (key part), Q8; onboarding reaches Inbox with "needs an LLM Key" |
| 6 | IMAP connect and polling, prefilter, classify, extract, Probe Reply, numbers guard | Q1, Q5 (IMAP), Q6, Q7 |
| 7 | Approval and send, `draft.reconcile`, Follow-up Replies | Q2, Q3, Q4 |
| 8 | Gmail connect, reader, send, revoke, 100 cap | Q2 and Q5 (Gmail parts) |
| 9 | History Scan with resumable cursor and 14-day Draft rule | Q5 (History), including a worker restart |
| 10 | Comp Points and Market | Q9 |
| 11 | Company Research, 24-hour cache | Q12 |
| 12 | Digest | Q11 |
| 13 | Account deletion, Admin usage | Q13, Q14 |
| 14 | Legacy import, `adminSyncChangedetection`, `adminRekeyCredentials` | Q15; import idempotent |
| 15 | Go live: `replicas = 1`; Viktor signs in once (Admin `member_checks` row) | L1, L2; a fresh sign-up reaches the privacy page with no approval step |
| 16 | Cut-over: `presence claim db:jobs`; restore staging schemas (R8); `import-legacy`; Viktor connects me@ and spam@ with no History Scan; `adminSyncChangedetection`; retire Python | L3 to L8, then L9 and L10 |
| 17 | Contract release after L1 to L10: drop schemas `job_hunter` and `recruiter_responder` | `\dn` in `jobs` lists `public` and `pgboss` only |

## Infra checklist

Paths in `~/code/infra`. Terraform on infra `master`, checked live afterwards.

1. Done. Database `jobs = { connection_limit = 10 }`, `stacks/dbaas/modules/dbaas/app_databases.tf`.
2. Done. Vault role `jobs` in `stacks/vault/app_db_roles.tf`, rotation `36 10 * * TUE` (slot 10:36 in `stacks/vault/main.tf`).
3. Done. Vault KV `secret/jobs`, seeded from stdin: `better_auth_secret`, `oidc_client_id` (`jobs`), `app_encryption_key` (R6), `claude_agent_token` (copy of `secret/claude-agent-service` `api_bearer_token`, R4), `smtp_password` (copy of the noreply@ entry of `secret/platform` `mailserver_accounts`, R10), `cdio_webhook_token`, `cdio_api_key` (copy of `secret/job-hunter`). `google_client_id` and `google_client_secret` wait for item 9. Infra-only, so Vault alone; `main.tf` names each copy's source so a rotation is copied again.
4. Done. Stack `stacks/jobs/` (`main.tf`, `authentik.tf`, `telemetry.tf`, `terragrunt.hcl`): `tanstack_app` with `host = "jobs.viktorbarzin.me"`, `signup_mode = "open"`, Viktor as initial and admin user, ingress from `traefik` and `changedetection`, the `app_secret_env` keys above, `extra_env` for claude-agent, SMTP through the in-cluster mailserver, `MAILBOX_HOST_ALIASES`, `CDIO_BASE_URL` and `GMAIL_CONNECT=off`.
5. Done. Worker `stacks/jobs/worker.tf`, modelled on `stacks/basket/worker.tf`: `jobs-worker`, Recreate, `args = ["entrypoints/worker.js"]`, `JOB_POOL_MAX=3`, same env and secrets, `termination_grace_period_seconds = 75`, requests `50m`/`256Mi`, limit `768Mi`. The legacy import runs in this pod with `kubectl exec` (R8).
6. Done. Applied in order dbaas, vault, `stacks/jobs`.
7. Done. CI onboarding with `scripts/offinfra-onboard jobs --clone <https-clone> --visibility public --namespace jobs --deploy "jobs=migrate,jobs" --keep-workflows` (HTTPS clone; the script does not read SSH remotes). Public repo, so no ghcr pull secret.
8. Done. Woodpecker repo id `620` in `ci_deploy_repos` (`stacks/woodpecker/repo-accounts.tf`); `.woodpecker/deploy.yml` also sets the `jobs-worker` image.
9. **Open.** Google Cloud OAuth client, made by the agent in the cluster browser's signed-in profile (`homelab browser run <script.js> --shared-context`). Ask Viktor before saving the support email: it is a personal detail sent to Google.
   1. https://console.cloud.google.com: project "jobs", no organisation; enable **Gmail API**.
   2. Branding: name "Jobs", home `https://jobs.viktorbarzin.me`, privacy `https://jobs.viktorbarzin.me/privacy`, authorised domain `viktorbarzin.me`.
   3. Audience **External**, publish to **In production**; do not submit for verification.
   4. Scopes `openid`, `.../auth/userinfo.email`, `.../auth/gmail.readonly`, `.../auth/gmail.send`.
   5. Web client, redirect `https://jobs.viktorbarzin.me/api/mailboxes/google/callback`.
   6. Client id and secret through a private secret card into `secret/jobs`; then set `GMAIL_CONNECT` on.
10. Done. Go live: `replicas = 1` for both Deployments (57601dd02).
11. Done. Retire Python (4a6df7ad5): job-hunter at 0 replicas, both CronJobs suspended; recruiter-responder at 0 replicas. Namespaces, databases and Vault entries stay until a later cleanup; the Grafana dashboard reads the frozen `job_hunter` database.

## Spec changes from research

spec.md was amended on 2026-12-26 for these findings:

| Requirement | What the plan does |
|---|---|
| `market.k-threshold` | The 2-User rule covers recruiter-mail Comp Points only; Job Source points always count, so the 465 migrated points show (R9). |
| `jobs.sources`, `outcome.jobs-parity` | levels.fyi answers 202 since 2026-11-15; LinkedIn, surveys and changedetection never produced a row. All ported and tested on fixtures; levels.fyi stops after 1 request as `blocked`. |
| `mailbox.google-oauth`, `mailbox.gmail-cap` | Gmail sits behind `GMAIL_CONNECT`; IMAP with an app password is always offered (R1). |
| `access.open-signup` | A homelab account outside Jobs's groups is refused by Authentik; the Admin adds it to "Jobs Users", and the privacy page says how to ask (R3). |
| `migrate.job-hunter-data` | 2 `self` rows are not pooled; monthly levels.fyi repeats collapse to the newest (R8). |
| US7 scenario 2 | Per-bucket counter `market_buckets.user_count`, kept on deletion (R9). |

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| `/api/webhooks/changedetection` checks a shared bearer token | changedetection.io sends a fixed header, no Authentik JWT | it cannot refresh a service-account token |
| A worker Deployment beside the web pod | polling, LLM calls up to 15 minutes and collection must not hold web connections | jobs in the web pod; Viktor approved as infra owner, budget 9 of 10 |
| Two staging schemas in `jobs` until the contract release | the import reads legacy data without old credentials in the app pod | three databases need two more Vault roles (R8) |
