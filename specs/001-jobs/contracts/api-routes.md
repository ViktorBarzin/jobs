# Contract: `/api` server routes

Server routes (`createFileRoute(...)({ server: { handlers } })`). Each new path is added to `known` in `src/start.ts`. Bodies and queries are validated with zod through `readJson` / `readQuery` from `@viktorbarzin/runtime`. The template's `/api/auth/*`, `/api/events` and `/healthz` stay as they are. `/api/items` is deleted with the example (AGENTS.md, "Replacing the example").

## `GET /api/roles`

- Caller: a non-browser client (CLI, agent) with a bearer token, or the signed-in browser. `appAuth.handleApi`.
- Query: `{ limit: 1..500 }`, default 100; anything else is 422.
- Returns `{ roles: [{ id, company, title, location, remotePolicy, level, payMin, payMax, payCurrency, applyUrl, firstSeenAt }] }`, newest `first_seen_at` first. Read-only over the shared catalogue; no User's data.
- The plumbing tests (`http.server.test.ts`, `cloud.server.test.ts`, `cloud-realtime.server.test.ts`) check the 401 and 403 paths, CSRF, framing, bearer tokens and the connection pool on it.

## `GET /api/mailboxes/google/start`

- Caller: the signed-in browser (session cookie). `requireMember`; 401 sends to sign-in.
- Query: `{ historyMonths: "0" | "1" | "3" | "6" | "12" }`, default `"3"`; `"0"` skips the History Scan (`history.skip`).
- Refuses with a redirect to `/settings/mailboxes?gmail=closed` when `GMAIL_CONNECT=off` or `google_grant_ledger` holds 100 rows (edge case "100 Users").
- Writes `oauth_states { state, user_sub, code_verifier, history_months, expires_at = now + 10 min }`.
- 302 to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri = https://jobs.viktorbarzin.me/api/mailboxes/google/callback`, `response_type=code`, `scope=openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=false`, `state`, `code_challenge`, `code_challenge_method=S256`.

## `GET /api/mailboxes/google/callback`

- Caller: Google's redirect in the same browser. `requireMember`; the `state` row must exist, be unexpired and belong to that `sub`, else 400 page.
- `error=access_denied` → redirect `/settings/mailboxes?gmail=denied`. Any other `error`, including Google's user-cap refusal → `?gmail=closed`.
- Exchanges the code at `https://oauth2.googleapis.com/token` (one attempt). Requires a `refresh_token` and both Gmail scopes in `scope`; a missing scope means the User unticked it, so the token is revoked and the redirect is `?gmail=scopes`.
- Reads `email` and `sub` from the verified `id_token`. Upserts `mailboxes` on `(user_sub, address)` with `kind = gmail`, encrypted refresh token, `status = connected`, and the History Scan months from the state row. Inserts `google_grant_ledger` on conflict do nothing. Gets the starting `historyId` from `users.getProfile`. Enqueues `history.scan`. All in one transaction, which publishes `mailboxKeys.all` to the User.
- 302 to `/settings/mailboxes?gmail=connected`.

## `POST /api/webhooks/changedetection`

- Caller: changedetection.io (`http://changedetection.changedetection.svc.cluster.local`), not a person, so there is no Authentik identity and `appAuth.handleApi` does not apply (plan.md, Complexity Tracking).
- Auth: `Authorization: Bearer <CDIO_WEBHOOK_TOKEN>`, compared in constant time. Missing env or a wrong token: 401 `{ error: "unauthorized" }`. A bearer header passes the CSRF check (`@viktorbarzin/auth` `csrf.js`).
- Query: `{ watch: uuid }`.
- Body, either:
  - JSON `{ uuid?: string, url: string, title?: string, diff_added?: string }`, or
  - any `text/plain` body, read as `diff_added`, with `url` and `title` taken from the watch list entry for `watch`.
- Size limit 256 KiB. 400 on a body that is neither.
- Effect: enqueues `cdio.notification` with `{ watch, url, title, diffAdded }` and answers 202 `{ status: "accepted" }`. Parsing into Roles happens in the job (contracts/jobs.md).
- Watch notification URL set by `adminSyncChangedetection`: `json://jobs.jobs.svc.cluster.local:3000/api/webhooks/changedetection?watch={{watch_uuid}}&+Authorization=Bearer%20<token>`. The Service is reachable from namespace `changedetection` only if the module's NetworkPolicy admits it: `ingress_from_namespaces = ["traefik", "changedetection"]` (plan.md, infra checklist).
