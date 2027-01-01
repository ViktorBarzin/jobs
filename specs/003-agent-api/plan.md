# Implementation Plan: Agent API

**Branch**: `003-agent-api` (work lands on `master` from worktrees) | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md) | **ADR**: `docs/adr/0004-personal-api-keys-for-agents.md`

## Summary

One operation registry wraps the `*.server.ts` functions the web's server functions already call. Three readers use it: a REST splat route under `/api/v1`, a stateless MCP route at `/api/mcp` (Basket's pattern), and the OpenAPI builder (zod 4's own `z.toJSONSchema`, as Basket). `agentApi` resolves the caller from a Jobs API Key or, failing that, through `appAuth.handleApi` (JWT or session). It then counts the request in Postgres and checks scope.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.4, as spec 001.

**Primary Dependencies**: adds `@modelcontextprotocol/sdk`, pinned exact at Basket's 1.32.3. No OpenAPI library: zod 4.6 `z.toJSONSchema` emits draft 2020-12, the JSON Schema dialect of OpenAPI 3.1.

**Storage**: tables `api_keys`, `api_rate_counts` ([data-model.md](data-model.md)); queue `apikey.notice`.

**Testing**: `bun test` with `TEST_DATABASE_URL`; HTTP tests call the built server as `src/server/http.server.test.ts` does; MCP tests use the SDK `Client` against `/api/mcp`; e2e for Settings > API Keys and `/agents`.

**Constraints**: one extra statement per API request (the rate upsert), no extra connection; web pool stays 5. No key in logs: the access log records method, path and status only, and errors never echo headers.

## Constitution Check

*Source: `.specify/memory/constitution.md` 1.0.0.*

| Principle | Result | Evidence |
|---|---|---|
| One default stack, shared plumbing in packages | Pass | One new library, the one Basket uses; OpenAPI from zod itself. |
| Server-only code stays in `*.server.ts` | Pass | `src/server/agent/*.server.ts`; routes import them only in handlers. |
| Server functions for the UI, `/api` routes for everyone else | Pass with one justified deviation | Every agent call is an `/api` route with zod. API Key callers are resolved before `appAuth.handleApi` (Complexity Tracking). |
| Every change is additive across one deploy | Pass | New tables, routes and queue only. |
| Writes notify inside their transaction | Pass | Operations call the same server functions, which publish; key create and revoke publish `apiKeyKeys.all`. |
| One codebase for Cloud and the infra path | Pass | Rate counts in Postgres, not memory, so 2 pods share them. Cloud refuses bearer tokens; Jobs does not run on Cloud (spec 001). |

## Design

**Caller** (`src/server/agent/caller.server.ts`):

```text
Authorization: Bearer jobs_...  -> sha256 -> api_keys (valid) -> member_checks(sub) -> appAuth.currentMembershipOrNull -> Caller{ user, scope: kind, keyId }
                                   not found / expired / revoked -> 401 invalid_api_key
any other credential           -> appAuth.handleApi -> Caller{ user, scope: full, keyId: null }
then: rate upsert (key or sub) -> 429 over 120; scope and admin check per operation
```

The key path asks `appAuth.currentMembershipOrNull`, which re-asks Authentik once the `member_checks` answer is over 15 minutes old, as the web path does; not a member is 403 `access_pending`. The re-check refreshes the owner's web sign-in tokens (`@viktorbarzin/auth` 2.0), so when the owner has no live web sign-in the key is 401 `unauthorized` until they sign in on the web again. It builds an `AuthUser` with `via: "token"` and that `admin`, so `appAuth.requireAdmin` and `llmFor` work unchanged. `last_used_at` is updated only when it is over 1 minute old.

**Keys** (`src/server/agent/api-keys.server.ts`): `createApiKey` makes 32 random bytes with `crypto.getRandomValues`. It stores sha256 and the hint, and sends `apikey.notice` in the same transaction. It returns the key once. `listApiKeys` never selects `hash`. `apikey.notice` (worker, `src/server/agent/handlers.server.ts`) mails through the Digest's `NoreplyMailer`, one attempt.

**REST**: `src/routes/api/v1/$.ts` matches `method` and `path` against the registry and parses input with the entry's zod schema. It returns `Response.json(output)`. `src/routes/api/v1/openapi[.]json.ts` is public. `src/start.ts` adds `/api/mcp` and `/api/v1/openapi.json` to `known` and bucket `["/api/v1/", "/api/v1"]`.

**MCP**: `src/routes/api/mcp.ts` and `src/server/agent/mcp.server.ts`, as Basket. `buildMcpServer(caller)` registers only the entries the caller's scope and admin flag allow.

## Project structure

```text
src/
├── routes/api/mcp.ts
├── routes/api/v1/{$.ts,openapi[.]json.ts}
├── routes/agents.tsx                        # public guide
├── routes/settings/api-keys.tsx             # + tab in settings/route.tsx
├── components/api-keys/{key-list,new-key-dialog}.tsx
├── lib/query-keys.ts                        # + apiKeyKeys
├── start.ts
└── server/
    ├── db/schema.server.ts
    ├── agent/{caller,rate-limit,api-keys,operations,openapi,mcp,handlers}.server.ts
    ├── agent/api-keys.functions.ts          # listApiKeys, createApiKey, revokeApiKey
    ├── account/account.server.ts            # deletes keys and counts
    └── jobs/{queues.server,types,maintenance.server}.ts
```

Contract: [operations.md](contracts/operations.md).

## Build sequence

Each step lands through `homelab work land --verify-cmd "bun run check && bun run build && bun run typecheck && bun run test && bun run test:e2e"`.

| # | Step | Verifiable end state |
|---|---|---|
| 1 | Schema, `api-keys.server.ts`, Settings > API Keys, `apikey.notice` | tests: only `hash` and `hint` stored; key shown once; 21st key refused; revoke; expiry 90 days; the fake noreply mailer gets one mail; e2e: make, see once, list, revoke |
| 2 | `caller.server.ts`, `rate-limit.server.ts`, splat route with `get_me` | tests: key → 200 with the right `sub`; revoked, expired, unknown → 401; JWT → same User; 121st call → 429 with `Retry-After`; key in the query string → 401 |
| 3 | All read operations; OpenAPI | tests: each read operation equals its server function's answer for a seeded User; another User's id → 404; the OpenAPI document lists every registry entry; parity test: every `createServerFn` export is in the registry or the web-only list |
| 4 | Write operations | tests: Read only key gets 403 on each write and the row is unchanged; `approve_draft` with a key moves the Draft to `sending` like the web; `delete_account` needs the phrase; `start_gmail_connect` returns the start URL |
| 5 | MCP route | SDK `Client` test: `initialize`, `tools/list` (Read only key sees only read tools), `tools/call list_threads`; GET → 405 |
| 6 | `/agents` page | e2e: signed out, 200, under 300 words, links to `/api/v1/openapi.json` |
| 7 | Live check | as Viktor, make a Read only key; `curl` `GET /api/v1/threads?view=waiting` → 200; `claude mcp add --transport http jobs https://jobs.viktorbarzin.me/api/mcp --header "Authorization: Bearer ..."` lists tools; revoke the key, next call 401 |

## Infra

None expected. `jobs.viktorbarzin.me` sits behind Traefik's CRS AppSec listener (`stacks/traefik/modules/traefik/crs-hosts.tf`). Step 7 sends a recruiter-text body to `check_draft` over REST and MCP. If CRS refuses it, the fix is a Terraform change there, not in the app.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| API Key callers skip `appAuth.handleApi`'s resolution | `resolveUser` treats any `Authorization` header as a JWT and refuses a Jobs key | Authentik service accounts per User need an admin each (ADR-0004) |
