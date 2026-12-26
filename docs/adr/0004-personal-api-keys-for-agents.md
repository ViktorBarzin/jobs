# Personal API Keys for Users' agents

Viktor wants any User to point their own agents at Jobs, over MCP at `/api/mcp` and REST at `/api/v1`. Our other apps accept only Authentik JWTs from service accounts that an admin creates (app-kit `docs/stack.md`, "API clients"), and a stranger who signed up cannot get one. So Jobs issues its own API Keys: a User makes one in Settings, Full or Read only, with a 90-day default expiry or Never. Jobs shows the key once, stores only its hash, records its last use and mails the User when one is made. A Full key can do everything the web can, including mailboxes, the LLM Key and account deletion; Viktor chose that over a narrower scope on 2026-12-26.

## Considered options

- **Authentik service accounts per User (the Basket model).** Rejected: an admin has to create each one, which does not fit open sign-up.
- **MCP OAuth with Authentik as the authorization server.** Rejected for now: each MCP client needs its own setup, and REST scripts still need a key.

## Consequences

- `/api` accepts two kinds of bearer: an Authentik JWT (existing) and a Jobs API Key. Both resolve to the same User.
- A leaked Full key can send mail and delete the account, so keys expire by default and creation is mailed.
