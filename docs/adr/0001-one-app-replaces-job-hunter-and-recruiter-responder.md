# One app replaces job-hunter and recruiter-responder

Before this app there were two Python services. job-hunter (FastAPI, 25,853 Roles and 467 Comp Points on 2026-12-26) scraped job boards and pay data. recruiter-responder triaged recruiter mail and drafted replies that were approved through OpenClaw cards in Telegram, and it was turned off on 2026-08-21. Viktor decided on 2026-12-26 to rebuild both as one TanStack Start app on the default stack, with a web UI and open sign-up. A recruiter's pay band is the same kind of fact as a Comp Point from a job board, and one database lets the Market screen join them. Viktor chose a single launch that switches both Python services off, not a phased cut-over.

## Considered options

- **Keep the Python workers and add a web UI.** Rejected: it leaves two languages and three databases for one product, and the workers carry Viktor-only assumptions (one mailbox, one profile in env vars).
- **Send recruiter data into job-hunter over an API.** Rejected: the drafting and approval flow is the part that needed a UI, and it would have stayed in the service that was turned off.

## Consequences

- The scraping and pay-parsing code moves from Python to TypeScript. The app-kit rule that numeric or ML work stays in Python does not apply here: the work is HTTP fetching, HTML parsing and currency conversion.
- recruiter-responder's OpenClaw plugin and Telegram cards are not ported. Approvals happen in the Inbox screen, and the Digest mail is the only push.
