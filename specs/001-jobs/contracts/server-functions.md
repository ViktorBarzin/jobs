# Contract: server functions (UI RPC)

`createServerFn` in `src/server/*.functions.ts`, validated with `.validator(zodSchema)` (Start 1.169). Each handler starts with `const user = await requireMember(getRequest())`; Admin-only ones add `await appAuth.requireAdmin(user)`. Handlers touch only the caller's rows (data-model.md, "Per-user isolation"); a missing or foreign id throws `ApiError(404)`. Writes publish an `invalidate` event in their transaction with keys from `src/lib/query-keys.ts`. Names and return shapes only grow across deploys: an old field goes a release after its replacement lands.

## Query keys (`src/lib/query-keys.ts`)

```ts
meKeys.all          = ["me"]
profileKeys.all     = ["profile"]
llmKeyKeys.all      = ["llm-key"]
mailboxKeys.all     = ["mailboxes"]
inboxKeys.all       = ["inbox"]; inboxKeys.thread(id) = ["inbox", "thread", id]
jobsKeys.all        = ["jobs"]          // shared: published to null
marketKeys.all      = ["market"]        // shared: published to null
researchKeys.thread(id) = ["research", id]
adminKeys.all       = ["admin"]
```

## Account and setup

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `getMe` | none | `{ sub, username, isAdmin, privacyAccepted, hasProfile, llm: "house" \| "own" \| "none", mailboxCount, gmailConnectOpen }` | access.*, llm.no-key-no-mail, mailbox.google-oauth |
| `acceptPrivacy` | none | `{ ok: true }` | access.privacy-page |
| `getProfile` | none | `{ level, currentPayGbp, floorGbp, targetPlaces: [{ id, kind, label }], stack, probeTemplate, digestEnabled, timeZone, probeTopics: { ticked, own } }` | profile.fields, profile.probe-topics, profile.location-search |
| `saveProfile` | same fields with `targetPlaces` as Place ids, zod ranges from data-model.md; `targetPlaces` and `probeTopics` (`probeTopicsInput`) optional, omitted keeps the stored ones; an id that is not a Place is a 400 `unknown_place` and nothing is saved | `{ ok: true, missingTopics: "topics"[] }`: `["topics"]` when the template has no `{topics}`, a warning; the save still happens. `{ ok: false, refused: { index, message }[] }` when an own Probe Topic line (given, or stored when none are given) fails the numbers guard against the pay and Floor being saved; nothing is saved | profile.fields, profile.probe-topics, draft.probe-template, draft.topics-placeholder |
| `setDigest` | `{ enabled: boolean }` | `{ ok: true }` | digest.opt-out |
| `getLlmKey` | none | `{ kind, baseUrl, model, checkedAt, lastError }` or `null`; never the key | llm.user-key, mailbox.encrypted-credentials |
| `saveLlmKey` | `{ kind: "openai_compatible", baseUrl: url, apiKey, model } \| { kind: "anthropic", apiKey, model }` | `{ ok: true } \| { ok: false, errorClass, message }`; one test call first | llm.user-key |
| `deleteLlmKey` | none | `{ ok: true }` | llm.no-key-no-mail |
| `deleteAccount` | `{ confirm: "delete my account" }` | redirects to `/goodbye` | account.delete, account.delete-keeps-comp-points |

`saveLlmKey` refuses the Admin (`llm.admin-house-model`), whose Settings shows "House model" instead.

## Mailboxes

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `listMailboxes` | none | `[{ id, kind, address, status, statusDetail, lastPolledAt, historyMonths, historyState }]` | mailbox.* |
| `connectImap` | `{ address, imapHost, imapPort, smtpHost, smtpPort, username, password, historyMonths: 0\|1\|3\|6\|12 }` (0 skips the History Scan, `history.skip`) | `{ ok: true, id } \| { ok: false, failed: "imap" \| "smtp" \| "host", message }` | mailbox.imap-smtp, history.range-choice |
| `disconnectMailbox` | `{ id }` | `{ ok: true }`; Gmail token revoked, secret deleted | mailbox.disconnect |
| `startHistoryScan` | `{ id, months: 1\|3\|6\|12 }` | `{ ok: true }`; enqueues `history.scan` | history.* |

Gmail connect is a browser redirect, so it starts at `/api/mailboxes/google/start` (api-routes.md).

## Inbox and Drafts

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `listInbox` | `{ view: "waiting" \| "all", cursor? }` | `{ threads: [{ id, subject, recruiterName, recruiterKind, companyName, roleTitle, level, location, remotePolicy, statedPay, state, lastRecruiterMessageAt, draft: { id, kind, variant, state, body, sendError } \| null }], nextCursor }`; or `{ blocked: "no_llm_key" }` | US1, llm.no-key-no-mail, llm.stop-on-auth-error |
| `getThread` | `{ id }` | thread fields, `messages: [{ direction, fromName, fromAddr, at, bodyText }]`, `drafts` history, `research` latest | access.own-data-only |
| `approveDraft` | `{ draftId, body?: string (1..10,000 chars) }` | `{ ok: true } \| { ok: false, reason: "not_waiting" }` | draft.approval-required, draft.approve-edit-ignore, outcome.approve-in-one-tap |
| `ignoreDraft` | `{ draftId }` | `{ ok: true }` | draft.approve-edit-ignore |
| `requestResearch` | `{ threadId }` | `{ id, cached: boolean }` | research.on-demand, research.cache-24h |
| `requestDraft` | `{ threadId, kind: "reply" \| "decline" }` | `{ ok: true } \| { ok: false, reason: "draft_open" }`; enqueues `thread.draft` | draft.on-request, inbox.thread-actions |

`approveDraft` runs `UPDATE drafts SET state='sending', approved_at=now(), body_sent=$body, outgoing_message_id=$id WHERE id=$draft AND user_sub=$sub AND state IN ('waiting','failed') RETURNING id` and, in the same transaction, sends `draft.send` with `{ db: fromDrizzle(tx, sql) }`. No row means `not_waiting`, so a double tap is safe. An edited `body` must pass the numbers guard (contracts/llm.md) first; a failing edit is refused with the matched text.

`requestDraft` refuses with `draft_open` when the thread has a Draft in `waiting`, `sending` or `failed`; otherwise it sends `thread.draft`, keyed on the thread, so a double tap makes one Draft. With no LLM Key it fails with 409 `no_llm_key`; while the User's LLM run is stopped (`llm.stop-on-auth-error`) it fails with 409 `llm_stopped` and the stored error.

## Roles and Market

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `searchPlaces` | `{ q: string ≤ 80 }` | at most 8 `{ id, kind, label }` whose name key starts with `placeKey(q)`: cities after countries and remote Places, then by population; `[]` for an empty key | profile.location-search |
| `listJobs` | `{ q?, locations?: Place id[] ≤ 20, levels?, remoteOnly?, withPayOnly?, cursor? }`; `locations` omitted is the Profile's target Places, `[]` is every location | `{ roles: [{ id, company, title, location, remotePolicy, level, pay: { min, max, currency, gbpMin, gbpMax } \| null, applyUrl, firstSeenAt, source }], nextCursor }`; ordered per data-model.md "Ranking" | jobs.* |
| `addCompany` | `{ boardUrl: url }` | `{ ok: true, company } \| { ok: false, reason: "unsupported_board" \| "exists" }` | jobs.add-company |
| `getMarket` | `{ company?, level?, location? }` | `{ buckets: [{ company, level, location, points, base: {median,min,max}, bonus, equity, total }] }`, GBP, from the research R9 query | market.* |

`getMarket`'s type has no Recruiter Thread, recruiter or User field (`access.own-data-only`, US3 scenario 4).

## Admin

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `adminUsage` | `{ days: 7 \| 30 }` | `{ users: number, mailboxes: {gmail, imap}, googleGrants: number, llmCalls: [{ backend, purpose, ok, count }], drafts: { waiting, sent, ignored, failed } }`; counts only, no other User's content | access.single-admin |
| `adminJobSources` | none | `[{ slug, enabled, cron, lastRunAt, lastStatus, lastError, lastCount, runs: last 8 }]` | jobs.sources, outcome.jobs-parity |
| `adminRunSource` | `{ slug }` | `{ ok: true }`; enqueues `collect.<slug>` | jobs.sources |
| `adminSyncChangedetection` | none | `{ created, existing, updated }`; idempotent: lists watches tagged `job-hunter`, creates missing ones from the watch list, PUTs any whose notification is not this app's webhook | jobs.sources |
| `adminRekeyCredentials` | none | `{ rewritten, remainingOnOldKey }` | mailbox.encrypted-credentials |
