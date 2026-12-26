# Contract: server functions (UI RPC)

`createServerFn` in `src/server/*.functions.ts`, validated with `.validator(zodSchema)` (Start 1.169 name). Every handler starts with `const user = await requireMember(getRequest())`; Admin-only ones add `await appAuth.requireAdmin(user)`. Each reads and writes only the caller's rows (data-model.md, "Per-user isolation"). A missing or foreign id throws `ApiError(404)`. Writes publish an `invalidate` event inside their transaction with keys from `src/lib/query-keys.ts`.

Per the constitution, names and return shapes only grow across deploys: a new field is added, an old one is removed a release later.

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
| `getProfile` | none | `{ level, currentPayGbp, floorGbp, targetLocations, stack, probeTemplate, digestEnabled }` | profile.fields |
| `saveProfile` | same fields, zod ranges from data-model.md | `{ ok: true }` | profile.fields, draft.probe-template |
| `setDigest` | `{ enabled: boolean }` | `{ ok: true }` | digest.opt-out |
| `getLlmKey` | none | `{ kind, baseUrl, model, checkedAt, lastError }` or `null`; never the key | llm.user-key, mailbox.encrypted-credentials |
| `saveLlmKey` | `{ kind: "openai_compatible", baseUrl: url, apiKey, model } \| { kind: "anthropic", apiKey, model }` | `{ ok: true } \| { ok: false, errorClass, message }`; one test call first | llm.user-key |
| `deleteLlmKey` | none | `{ ok: true }` | llm.no-key-no-mail |
| `deleteAccount` | `{ confirm: "delete my account" }` | redirects to `/goodbye` | account.delete, account.delete-keeps-comp-points |

`saveLlmKey` refuses for the Admin (`llm.admin-house-model`): the Admin's Settings shows "House model" instead of the form.

## Mailboxes

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `listMailboxes` | none | `[{ id, kind, address, status, statusDetail, lastPolledAt, historyMonths, historyState }]` | mailbox.* |
| `connectImap` | `{ address, imapHost, imapPort, smtpHost, smtpPort, username, password, historyMonths: 0\|1\|3\|6\|12 }` (0 skips the History Scan, `history.skip`) | `{ ok: true, id } \| { ok: false, failed: "imap" \| "smtp" \| "host", message }` | mailbox.imap-smtp, history.range-choice |
| `disconnectMailbox` | `{ id }` | `{ ok: true }`; Gmail token revoked, secret deleted | mailbox.disconnect |
| `startHistoryScan` | `{ id, months: 1\|3\|6\|12 }` | `{ ok: true }`; enqueues `history.scan` | history.* |

Gmail connect starts at the `/api/mailboxes/google/start` route (api-routes.md), because it is a browser redirect.

## Inbox and Drafts

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `listInbox` | `{ view: "waiting" \| "all", cursor? }` | `{ threads: [{ id, subject, recruiterName, recruiterKind, companyName, roleTitle, level, location, remotePolicy, statedPay, state, lastRecruiterMessageAt, draft: { id, kind, variant, state, body, sendError } \| null }], nextCursor }`; or `{ blocked: "no_llm_key" }` | US1, llm.no-key-no-mail, llm.stop-on-auth-error |
| `getThread` | `{ id }` | thread fields, `messages: [{ direction, fromName, fromAddr, at, bodyText }]`, `drafts` history, `research` latest | access.own-data-only |
| `approveDraft` | `{ draftId, body?: string (1..10,000 chars) }` | `{ ok: true } \| { ok: false, reason: "not_waiting" }` | draft.approval-required, draft.approve-edit-ignore, outcome.approve-in-one-tap |
| `ignoreDraft` | `{ draftId }` | `{ ok: true }` | draft.approve-edit-ignore |
| `requestResearch` | `{ threadId }` | `{ id, cached: boolean }` | research.on-demand, research.cache-24h |

`approveDraft` runs one `UPDATE drafts SET state='sending', approved_at=now(), body_sent=$body, outgoing_message_id=$id WHERE id=$draft AND user_sub=$sub AND state IN ('waiting','failed') RETURNING id`, and in the same transaction sends `draft.send` with `{ db: fromDrizzle(tx, sql) }`. No returned row means `not_waiting`, which makes a double tap safe. An edited `body` passes the numbers guard (contracts/llm.md) before the update; a failing edit is refused with the matched text, since the User may not see why it is risky.

## Roles and Market

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `listJobs` | `{ q?, locations?, levels?, remoteOnly?, withPayOnly?, cursor? }` | `{ roles: [{ id, company, title, location, remotePolicy, level, pay: { min, max, currency, gbpMin, gbpMax } \| null, applyUrl, firstSeenAt, source }], nextCursor }`; ordered per data-model.md "Ranking" | jobs.* |
| `addCompany` | `{ boardUrl: url }` | `{ ok: true, company } \| { ok: false, reason: "unsupported_board" \| "exists" }` | jobs.add-company |
| `getMarket` | `{ company?, level?, location? }` | `{ buckets: [{ company, level, location, points, base: {median,min,max}, bonus, equity, total }] }`, GBP, from the research R9 query | market.* |

`getMarket` returns no Recruiter Thread, recruiter or User field, by type (`access.own-data-only`, US3 scenario 4).

## Admin

| Function | Input | Returns | Requirement IDs |
|---|---|---|---|
| `adminUsage` | `{ days: 7 \| 30 }` | `{ users: number, mailboxes: {gmail, imap}, googleGrants: number, llmCalls: [{ backend, purpose, ok, count }], drafts: { waiting, sent, ignored, failed } }`; counts only, no other User's content | access.single-admin |
| `adminJobSources` | none | `[{ slug, enabled, cron, lastRunAt, lastStatus, lastError, lastCount, runs: last 8 }]` | jobs.sources, outcome.jobs-parity |
| `adminRunSource` | `{ slug }` | `{ ok: true }`; enqueues `collect.<slug>` | jobs.sources |
| `adminSyncChangedetection` | none | `{ created, existing, updated }`; idempotent: lists watches tagged `job-hunter`, creates the missing ones from the watch list and rewrites an existing watch whose notification is not this app's webhook (PUT) | jobs.sources |
| `adminRekeyCredentials` | none | `{ rewritten, remainingOnOldKey }` | mailbox.encrypted-credentials |
