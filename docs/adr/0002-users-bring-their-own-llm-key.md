# Users bring their own LLM key

Sign-up is open, and every mail feature (sorting, Comp Point extraction, Drafts, Company Research) calls an LLM. The house model is claude-agent-service, which runs on Viktor's usage-billed Enterprise seat and takes about 2 minutes per call on its restricted pod, with all callers in one queue. Viktor's rule is zero new spend. So only the Admin uses the house model, and every other User adds an LLM Key: either an OpenAI-compatible endpoint (base URL, key, model), which covers OpenAI, OpenRouter, Groq and NVIDIA's free tier, or Anthropic's native API. A User with no LLM Key gets the Roles and Market screens and no mail features.

## Considered options

- **House Claude for every User, with a cap.** Rejected: Viktor's bill grows with every sign-up.
- **NVIDIA's free endpoint for everyone but the Admin.** Rejected by Viktor in favour of user keys. It also ties every User to one free quota that the app does not control.

## Consequences

- LLM Keys are secrets of other people. They are encrypted at rest with the same key as mailbox credentials and are never shown again after they are saved.
- Every LLM call goes through one adapter with two back ends. Recruiter mail is untrusted input, so no call gives the model tools.
