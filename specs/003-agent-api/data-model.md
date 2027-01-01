# Data model: Agent API

New tables in `src/server/db/schema.server.ts`; conventions as in spec 001 data-model.md.

## `api_keys` (API Key)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_sub` | varchar(255) | |
| `name` | varchar(100) | |
| `kind` | varchar(4) | `full` or `read` |
| `hash` | char(64) unique | sha256 hex of the whole key (`apikey.stored-hashed`) |
| `hint` | varchar(12) | `jobs_` plus the first 4 key characters, shown in the list |
| `created_at` | timestamptz | |
| `last_used_at` | timestamptz null | written at most once a minute per key |
| `expires_at` | timestamptz null | `created_at + 90 days`, or null for Never |
| `revoked_at` | timestamptz null | |

Index `(user_sub, created_at desc)`. At most 20 unrevoked keys per User.

**Key format**: `jobs_` plus 32 random bytes in base64url (43 characters). A key of 256 random bits needs no slow hash: sha256 is enough, and lookup is by `hash`.

**Valid**: row found, `revoked_at` null, `expires_at` null or in the future, and a `member_checks` row for `user_sub`. The User must also be a member now (`appAuth.currentMembershipOrNull`, re-asked after 15 minutes from the owner's web sign-in), else 403 `access_pending`; when that re-check cannot run because the owner has no live web sign-in, 401 `unauthorized`.

## `api_rate_counts`

| Column | Type | Notes |
|---|---|---|
| `bucket` | varchar(300) | `key:<api_keys.id>` or `sub:<user_sub>` for JWT and session callers |
| `minute` | timestamptz | `date_trunc('minute', now())` |
| `count` | integer | |

PK `(bucket, minute)`. One upsert per request: `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1 RETURNING count`. The daily `maintenance.sweep` deletes rows over 1 hour old; at 1,440 rows a day per busy key the table stays small.

## Account deletion

The deletion transaction (spec 001 data-model.md) also deletes `api_keys` and `api_rate_counts` rows of the User.
