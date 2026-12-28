# Data model: Auto Probe

Additive changes to `src/server/db/schema.server.ts`; conventions as in spec 001 data-model.md.

## `profiles`, new columns

| Column | Type | Notes |
|---|---|---|
| `brief` | text null | at most 2,000 chars (`brief.edit`); empty string saved as null |
| `time_zone` | varchar(64) not null default `'Europe/London'` | IANA name, checked with `Intl.DateTimeFormat` on save |
| `auto_probe_enabled` | boolean not null default false | `autoprobe.default-off`; true only while `brief` is not null |
| `auto_probe_enabled_at` | timestamptz null | set when switched on; mail before it is never Auto Probed |
| `auto_probe_daily_cap` | smallint not null default 10 | 1 to 50 |

## `recruiter_threads`, new columns

| Column | Type | Notes |
|---|---|---|
| `fit` | varchar(8) null | `fit`, `maybe`, `not_fit`; null without a Brief or when the call failed |
| `fit_reason` | varchar(200) null | one line, shown only to the User |

Written once, in the transaction that first stores the extract (`fit.set-once`).

## `drafts`, changes

| Column | Type | Notes |
|---|---|---|
| `kind` | existing | gains `decline` (`fit.decline-draft`) |
| `auto_send_at` | timestamptz null | set: a scheduled Auto Probe; null: needs Approval. Kept after the send |
| `sent_by` | varchar(12) null | `approval` or `auto_probe`, set on the move to `sending` |
| `source` | varchar(8) null | spec 001 data-model.md; only `model` may be scheduled or sent as an Auto Probe (`autoprobe.model-text`) |

Partial index `drafts_auto_due` on `(user_sub, auto_send_at)` where `auto_send_at is not null`.

State machine of spec 001, plus:

```text
waiting (auto_send_at set) --draft.auto-probe, rechecks pass--> sending (sent_by auto_probe)
waiting (auto_send_at set) --Cancel, switch off, new recruiter mail, recheck fails--> waiting (auto_send_at null)
```

- Two writers move a row to `sending`: `approveDraftFor` (any kind) and `runAutoProbe` (kind `probe` only, `auto_send_at <= now()`). A test reads every UPDATE that sets `sending` and fails on a third.
- Approve and ignore set `auto_send_at` to null, so it stays set only on scheduled and auto-sent rows.
- **Cap count**: rows of the User with `auto_send_at` inside the target local day.

## `setup_interviews` (Setup Interview)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_sub` | varchar(255) | partial unique on `user_sub` where `state in ('asking','thinking','proposed','failed')` (`interview.resume`) |
| `state` | varchar(10) | `thinking`, `asking`, `proposed`, `failed`, `saved`, `abandoned` |
| `rounds` | jsonb not null default `[]` | `[{ questions: Question[], answers: Answer[] \| null }]` (contracts/interview.md) |
| `proposal` | jsonb null | `{ brief, profile: { level?, floorGbp?, targetPlaces?: { id, kind, label }[], stack?, probeTopics? } }` (contracts/interview.md); proposals stored before Places hold `targetLocations` instead, which the editor ignores |
| `error` | text null | LLM error class and message |
| `created_at`, `updated_at` | timestamptz | |

```text
[*] -> thinking -> asking -> thinking -> ... -> proposed -> saved
thinking -> failed -> thinking (retry)
asking | proposed | failed -> abandoned
```

Deleted with the User (`account.delete`).

## `digest_sends`

No change. "Since the last Digest" is the newest earlier row's `sent_at`, else 24 hours.
