# Contract: `/api` server routes

Server routes (`createFileRoute(...)({ server: { handlers } })`), each path listed in `known` in `src/start.ts`. Bodies and queries are validated with zod via `readJson` / `readQuery` from `@viktorbarzin/runtime`. The template's `/api/auth/*`, `/api/events` and `/healthz` stay; `/api/items` is deleted with the example.

## `GET /api/roles`

- Caller: a bearer-token client (CLI, agent) or the signed-in browser. `appAuth.handleApi`.
- Query: `{ limit: 1..500 }`, default 100; else 422.
- Returns `{ roles: [{ id, company, title, location, remotePolicy, level, payMin, payMax, payCurrency, applyUrl, firstSeenAt }] }`, newest `first_seen_at` first. Shared catalogue only, no User's data.
- `http.server.test.ts`, `cloud.server.test.ts` and `cloud-realtime.server.test.ts` test 401, 403, CSRF, framing, bearer tokens and the connection pool on it.

## `GET /api/mailboxes/google/start`

- Caller: signed-in browser. `requireMember`; 401 sends to sign-in.
- Query: `{ historyMonths: "0" | "1" | "3" | "6" | "12" }`, default `"3"`; `"0"` skips the History Scan (`history.skip`).
- Redirects to `/settings/mailboxes?gmail=closed` when `GMAIL_CONNECT=off` or `google_grant_ledger` holds 100 rows.
- Writes `oauth_states { state, user_sub, code_verifier, history_months, expires_at = now + 10 min }`.
- 302 to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri = https://jobs.viktorbarzin.me/api/mailboxes/google/callback`, `response_type=code`, `scope=openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=false`, `state`, `code_challenge`, `code_challenge_method=S256`.

## `GET /api/mailboxes/google/callback`

- Caller: Google's redirect. `requireMember`; the `state` row must exist, be unexpired and match the `sub`, else a 400 page.
- `error=access_denied` → `/settings/mailboxes?gmail=denied`. Any other `error`, including Google's user cap → `?gmail=closed`.
- Exchanges the code at `https://oauth2.googleapis.com/token` (one attempt). Needs a `refresh_token` and both Gmail scopes; a missing scope revokes the token and redirects to `?gmail=scopes`.
- In one transaction: reads `email` and `sub` from the verified `id_token`; upserts `mailboxes` on `(user_sub, address)` with `kind = gmail`, the encrypted refresh token, `status = connected` and the state row's months; inserts `google_grant_ledger` on conflict do nothing; stores the starting `historyId` from `users.getProfile`; enqueues `history.scan`; publishes `mailboxKeys.all` to the User.
- 302 to `/settings/mailboxes?gmail=connected`.

## `POST /api/webhooks/changedetection`

- Caller: changedetection.io (`http://changedetection.changedetection.svc.cluster.local`). No Authentik identity, so not `appAuth.handleApi` (plan.md, Complexity Tracking).
- Auth: `Authorization: Bearer <CDIO_WEBHOOK_TOKEN>`, constant-time compare. Missing env or wrong token: 401 `{ error: "unauthorized" }`. A bearer header passes the CSRF check (`@viktorbarzin/auth` `csrf.js`).
- Query: `{ watch: uuid }`.
- Body: JSON `{ uuid?: string, url: string, title?: string, diff_added?: string }`, or any `text/plain` body read as `diff_added`, with `url` and `title` from the watch list entry. Limit 256 KiB; 400 on anything else.
- Enqueues `cdio.notification` with `{ watch, url, title, diffAdded }`, answers 202 `{ status: "accepted" }`. The job parses Roles (contracts/jobs.md).
- `adminSyncChangedetection` sets the notification URL `json://jobs.jobs.svc.cluster.local:3000/api/webhooks/changedetection?watch={{watch_uuid}}&+Authorization=Bearer%20<token>`. The module's NetworkPolicy must admit it: `ingress_from_namespaces = ["traefik", "changedetection"]`.
