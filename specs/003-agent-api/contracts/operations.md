# Contract: operations

One registry, `src/server/agent/operations.server.ts`. Each entry: `name` (the MCP tool), `method` and `path` (REST), `scope` (`read` or `full`), `admin` (optional), `summary`, `input` (zod object), `output` (zod), `run(ctx, input)`. `run` calls the same `*.server.ts` function as the web's server function and reuses its zod schema. REST input is path params plus query (GET) or JSON body (others), merged and parsed by `input`.

## Calls

| Tool | REST | Scope | Calls | Web server function |
|---|---|---|---|---|
| `get_me` | GET /me | read | `loadMe` | `getMe` |
| `get_profile` | GET /profile | read | `getOrCreateProfile`; answers the Probe Topics too, and the target Places as `{ id, kind, label }` | `getProfile` |
| `save_profile` | PUT /profile | full | `saveProfile`; `targetPlaces` sets the target locations by Place id or by the Place objects `get_profile` returns (`profile.location-search`), `probeTopics` the Probe Topics, each omitted keeps them; a refused own line answers `{ ok: false, refused }`; an id that is not a Place is a 400 `unknown_place`; the old `targetLocations` field is a 400 `validation_error` that names `targetPlaces` | `saveProfile` |
| `set_digest` | PUT /digest | full | `setDigest` | `setDigest` |
| `get_brief` | GET /brief | read | spec 002 `getBrief` | `getBrief` |
| `save_brief` | PUT /brief | full | spec 002 `saveBrief` | `saveBrief` |
| `set_auto_probe` | PUT /auto-probe | full | spec 002 `setAutoProbe`; its summary says Auto Probe sends model-written Probe Replies (`autoprobe.model-text`) | `setAutoProbe` |
| `get_interview` | GET /interview | read | spec 002 | `getInterview` |
| `start_interview` | POST /interview | full | spec 002 | `startInterview` |
| `answer_interview` | POST /interview/{id}/answers | full | spec 002 | `answerRound` |
| `retry_interview` | POST /interview/{id}/retry | full | spec 002 | `retryRound` |
| `save_interview` | POST /interview/{id}/save | full | spec 002; `profile.probeTopics` sets the Probe Topics; a refused own line answers `{ ok: false, refused }` | `saveInterview` |
| `abandon_interview` | DELETE /interview/{id} | full | spec 002 | `abandonInterview` |
| `get_llm_key` | GET /llm-key | read | `getLlmKey` | `getLlmKey` |
| `save_llm_key` | PUT /llm-key | full | `saveLlmKey` | `saveLlmKey` |
| `delete_llm_key` | DELETE /llm-key | full | `deleteLlmKey` | `deleteLlmKey` |
| `list_mailboxes` | GET /mailboxes | read | `listMailboxViews` | `listMailboxes` |
| `connect_imap` | POST /mailboxes/imap | full | `connectImapMailbox` | `connectImap` |
| `start_gmail_connect` | POST /mailboxes/gmail | full | returns `{ url }` of `/api/mailboxes/google/start?historyMonths=` | Gmail button |
| `disconnect_mailbox` | DELETE /mailboxes/{id} | full | `disconnectMailboxFor` | `disconnectMailbox` |
| `start_history_scan` | POST /mailboxes/{id}/history-scan | full | `startHistoryScanFor` | `startHistoryScan` |
| `list_threads` | GET /threads | read | `inboxPage` | `listInbox` |
| `get_thread` | GET /threads/{id} | read | `getThreadDetail` | `getThread` |
| `check_draft` | POST /drafts/{id}/check | read | `checkDraftText` | `checkDraft` |
| `approve_draft` | POST /drafts/{id}/approve | full | `approveDraftFor` | `approveDraft` |
| `ignore_draft` | POST /drafts/{id}/ignore | full | `ignoreDraftFor` | `ignoreDraft` |
| `undo_draft` | POST /drafts/{id}/undo | full | `undoDraftFor` | `undoDraft` |
| `cancel_auto_probe` | POST /drafts/{id}/cancel-auto-probe | full | spec 002 | `cancelAutoProbe` |
| `request_draft` | POST /threads/{id}/draft | full | `requestDraftFor`; body `{ kind: "reply" \| "decline" }` | `requestDraft` |
| `get_research` | GET /threads/{id}/research | read | `researchForThread` | `getResearch` |
| `request_research` | POST /threads/{id}/research | full | `requestResearchFor` | `requestResearch` |
| `search_places` | GET /places | read | `searchPlaces`: at most 8 Places whose name starts with `q`, accents and case aside, countries and regions first, then by population (`profile.location-search`) | `searchPlaces` |
| `list_roles` | GET /roles | read | `listRolesFor`; `locations` are Place ids (`jobs.place-match`), omitted is the Profile's target Places, empty is every location | `listJobs` |
| `list_source_notices` | GET /roles/notices | read | `sourceNotices` | `listSourceNotices` |
| `add_company` | POST /companies | full | `addCompanyBoard` | `addCompany` |
| `get_market` | GET /market | read | `loadMarket` | `getMarket` |
| `list_api_keys` | GET /api-keys | read | `listApiKeys` | `listApiKeys` |
| `revoke_api_key` | DELETE /api-keys/{id} | full | `revokeApiKey` | `revokeApiKey` |
| `delete_account` | DELETE /account | full | `deleteAccountData`; body `{ confirm: "delete my account" }`; answers `{ deleted: true }` | `deleteAccount` |
| `admin_usage` | GET /admin/usage | read, admin | `loadAdminUsage` | `adminUsage` |
| `admin_job_sources` | GET /admin/sources | read, admin | `listJobSources` | `adminJobSources` |
| `admin_run_source` | POST /admin/sources/{slug}/run | full, admin | `queueForSource`, then sends the job | `adminRunSource` |
| `admin_sync_changedetection` | POST /admin/changedetection/sync | full, admin | `syncChangedetection` | `adminSyncChangedetection` |
| `admin_rekey_credentials` | POST /admin/rekey | full, admin | `rekeyCredentials` | `adminRekeyCredentials` |

REST paths are under `/api/v1`. `GET /api/v1/openapi.json` is outside the registry and needs no key.

**Web only, by design** (the parity test lists them): `createApiKey` (`apikey.web-only-create`), `acceptPrivacy`, `getAccessStatus`, `recheckAccess`, `getShellStatus`, `getAdminOverview`, `getTelemetrySettings`, `getMyFloor` (covered by `get_profile`).

## Errors

The envelope of `@viktorbarzin/runtime`: `{ error: { code, message, details? } }`.

| Status | Code |
|---|---|
| 400 | `validation_error`, with zod issues |
| 401 | `unauthorized` (no or bad credential), `invalid_api_key` (unknown, expired or revoked) |
| 403 | `read_only_key`; `forbidden` (Admin only, from `appAuth.requireAdmin`) |
| 404 | `not_found`, also for another User's id |
| 429 | `rate_limited`, with `Retry-After` in seconds |

MCP: a tool that fails returns `isError: true` with the same envelope as text. A write tool is not listed for a Read only key; called by name, it returns `read_only_key`.

## MCP

- `POST /api/mcp`; `GET` and `DELETE` answer 405, as Basket's `src/routes/api/mcp.ts`.
- Per request: `new McpServer({ name: "jobs", version }, { instructions })`, tools registered with `registerTool(name, { title, description, inputSchema, outputSchema, annotations })`, then `new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`, `server.connect`, `transport.handleRequest(request)`, `server.close()`.
- Annotations: `readOnlyHint: true` on read tools; `destructiveHint: true` on `delete_account`, `disconnect_mailbox`, `delete_llm_key`, `revoke_api_key`; `openWorldHint: true` on `approve_draft` (it sends mail).
- Results: `structuredContent` plus the same JSON as text.

## OpenAPI

`openApiDocument(origin)` in `src/server/agent/openapi.server.ts`, as Basket's: OpenAPI `3.1.0`, schemas from `z.toJSONSchema(schema, { io, unrepresentable: "any" })` (draft 2020-12, the dialect of OpenAPI 3.1), `io: "input"` for parameters and bodies, `"output"` for answers. Security scheme `bearer` (`type: http`, `scheme: bearer`), described as an API Key or an Authentik JWT.
