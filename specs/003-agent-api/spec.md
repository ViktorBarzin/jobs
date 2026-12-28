# Feature Specification: Agent API

**Feature Branch**: `003-agent-api`

**Created**: 2026-12-26

**Status**: Draft

**Input**: Viktor's decisions of 2026-12-26. Terms: `GLOSSARY.md` (API Key). Reasons: `docs/adr/0004`.

A User points their own agents at Jobs with an API Key, over MCP or REST, and the agent can do what the User can do in the web.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Make an API Key (Priority: P1)

**Why this priority**: Nothing else works without one.

**Independent Test**: Make a key in Settings, copy it, reload, revoke it; read the creation mail.

**Acceptance Scenarios**:

1. **When** a User makes a key with a name, Full or Read only, and 90 days or Never, **Then** the key shows once and the list shows name, kind, created, last used and expiry.
2. **Then** the User gets a mail naming the key, its kind and expiry.
3. **When** the User revokes it, **Then** its next request gets 401.

---

### User Story 2 - An agent reads over MCP (Priority: P1)

**Why this priority**: Viktor's agents ask "what is waiting?" first.

**Independent Test**: Add `/api/mcp` with a Read only key to an MCP client; list tools; call the waiting-threads tool.

**Acceptance Scenarios**:

1. **Given** a Read only key, **When** the client lists tools, **Then** it sees only reading tools.
2. **When** it lists waiting threads, **Then** it gets the same threads and Drafts the Inbox shows.

---

### User Story 3 - An agent acts with a Full key (Priority: P1)

**Why this priority**: An agent that can only read still needs the User to tap.

**Independent Test**: With a Full key, approve a Draft, cancel an Auto Probe, save a Brief, connect an IMAP mailbox; check each in the web.

**Acceptance Scenarios**:

1. **When** the agent approves a Draft, as written or edited, **Then** it sends as if the User pressed Send.
2. **When** the agent starts a Gmail connect, **Then** it gets a link the User opens in a signed-in browser.
3. **When** the agent runs the Setup Interview, **Then** it gets the same question cards and proposal as the web.
4. **Given** a Read only key, **When** it tries any write, **Then** it gets 403 and nothing changes.

---

### User Story 4 - A script uses REST (Priority: P2)

**Why this priority**: Scripts and non-MCP agents need plain HTTP.

**Independent Test**: Fetch `/api/v1/openapi.json`, call `GET /api/v1/threads` with a key and with an Authentik JWT.

**Acceptance Scenarios**:

1. **Then** both calls return the same threads for the same User.
2. **When** a key makes its 121st request in a minute, **Then** it gets 429 with a wait time.

---

### User Story 5 - Read the guide (Priority: P3)

**Why this priority**: A User sets up an agent from one page.

**Independent Test**: Open `/agents` signed out.

**Acceptance Scenarios**:

1. **Then** it says how to make a key, connect over MCP and REST, and where the OpenAPI document is.

---

### Edge Cases

- An expired, revoked or unknown key, or a key of a deleted User: 401.
- A Read only key calls a write tool by name over MCP: an error result naming `read_only_key`.
- Account deletion over the API needs the same typed confirmation as the web.
- Interview rounds take minutes on the house model: the write returns at once and the agent reads the next round later.
- A key in a URL query or request body is refused; only the Authorization header counts.

## Requirements *(mandatory)*

### Functional Requirements

**API Keys**

- **apikey.create**: Users MUST be able to make an API Key in Settings with a name, kind Full or Read only, and expiry 90 days (default) or Never.
- **apikey.shown-once**: A key MUST be shown once, at creation.
- **apikey.stored-hashed**: Jobs MUST store only a hash of each key.
- **apikey.list**: Settings MUST list each key's name, kind, created, last used and expiry.
- **apikey.revoke**: Users MUST be able to revoke a key; it stops working at once.
- **apikey.creation-mail**: Making a key MUST mail the User its name, kind and expiry, from noreply@viktorbarzin.me, whatever the Digest setting.
- **apikey.web-only-create**: Keys MUST be made only in the web; the API can list and revoke them.
- **apikey.deleted-with-account**: Account deletion MUST delete the User's keys.

**Access**

- **api.auth**: `/api/mcp` and `/api/v1` MUST accept a Bearer API Key or the existing Authentik JWT; both act as the same User.
- **api.full**: A Full key MUST reach every action the web offers the User: Inbox and Drafts (approve, edit, ignore, undo, cancel Auto Probe, ask for a Draft or a decline), Brief, Setup Interview, Profile, LLM Key, mailboxes (connect IMAP, disconnect, History Scan), Company Research, Roles, Market and account deletion. Admin actions need the Admin.
- **api.read-only**: A Read only key MUST reach every reading action and no write; a write gets 403 `read_only_key`.
- **api.approval**: An Approval through a Full key or JWT MUST count as the User's Approval (`draft.approval-required`).
- **api.own-data-only**: The API MUST show only the caller's data; another User's id gets 404.
- **api.gmail-link**: Gmail connect MUST return the start URL for a browser; the API cannot finish it.
- **api.rate-limit**: Each key, and each JWT User, MUST be held to 120 requests a minute; beyond it, 429 with `Retry-After`.
- **api.no-key-in-logs**: Keys MUST NOT appear in logs, error reports or responses after creation.

**Interfaces**

- **api.one-operation-set**: MCP tools and REST endpoints MUST be one set of operations with the same names and schemas.
- **api.mcp**: MCP MUST be served at `/api/mcp` over stateless Streamable HTTP with JSON responses; a client lists only the tools its key may call.
- **api.rest**: REST MUST be served under `/api/v1`, with an OpenAPI 3.1 document at `/api/v1/openapi.json` that anyone can read.
- **agents.guide**: `/agents` MUST be a public page of under 300 words covering keys, MCP, REST and the OpenAPI link.

### Key Entities

API Key: `GLOSSARY.md`; fields: [data-model.md](data-model.md); operations: [contracts/operations.md](contracts/operations.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.agent-connect-under-2min**: From opening Settings to an MCP client listing tools takes under 2 minutes.
- **outcome.web-parity**: Every User action in the web has an operation, checked by a test.
- **outcome.read-only-writes-nothing**: Zero writes succeed with a Read only key.
- **outcome.revoke-immediate**: A revoked key fails on its next request.
- **outcome.no-plaintext-keys**: The database holds no key in plain text.

## Assumptions

- MCP OAuth sign-in is out of scope (ADR-0004).
- Privacy acceptance and sign-in stay in the web; a key exists only after both.
- Gmail consent stays a browser step (Google's rule).
