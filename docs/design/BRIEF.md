# Design mock brief: Jobs

This brief produced the design mocks. Viktor chose Tide (`docs/design/tide/index.html`, made by Codex GPT-6.3 Astra) on 2026-12-26 over eight other directions. Each mock was one self-contained `index.html` (inline CSS and JS; Google Fonts links allowed; no build step, no frameworks, no external images). It is a static, clickable mock with fake data, not the real app.

## The product

Jobs (jobs.viktorbarzin.me) helps a senior software engineer handle recruiter outreach and read the job market. Vocabulary is fixed; use these words exactly in the UI (see `/home/wizard/code/jobs/GLOSSARY.md`): Recruiter Thread, Draft, Probe Reply, Follow-up Reply, Approval, Comp Point, Market Bucket, Floor, Profile, Connected Mailbox, Role, Job Source, Digest, Company Research.

Core loop: a recruiter mails the user. Jobs reads the mail, pulls out company, role, level, location, remote policy, stack and any pay, and writes a Probe Reply asking for the pay band, level, location, remote policy and team. Nothing is sent until the user approves: **Send**, **Edit**, or **Ignore**. When the recruiter answers with numbers, a Comp Point is recorded and a Follow-up Reply is drafted (polite decline under the user's private Floor, ask for a call above it). Comp Points from all users pool into the Market screen.

The user approves Drafts mostly on an iPhone, so the phone Inbox matters as much as desktop.

## Screens (one page, client-side tabs)

The page must select its tab from the URL hash: `#inbox`, `#roles`, `#market` (default `#inbox`), and update the hash when the user switches tabs. A Settings tab may exist but is not judged.

1. **Inbox**: list of Recruiter Threads (about 7). Each row: company, role title, recruiter name and agency or in-house, age, state (Draft waiting, Replied, Ignored, Follow-up waiting). One thread is open: the recruiter's original mail, the extracted fields (Role, Level, Location, Remote, Stack, Comp; Comp is always shown, and says "not stated" when missing), and the Probe Reply Draft with Send, Edit, Ignore. Show one thread that has reached a Follow-up Reply with a recorded Comp Point. Make "N Drafts waiting" obvious.
2. **Roles**: shared catalogue of openings ranked for the user's Profile. Filters (location, level, remote, has pay). Each Role: company, title, location, remote policy, level, pay if known, Job Source (Greenhouse, Lever, Ashby, HN Who's Hiring, LinkedIn), age, link out. About 12 rows. Mark one Job Source as blocked ("levels.fyi: blocked since 15 Nov").
3. **Market**: pay by company, level and location in GBP. For each Market Bucket: median and range of base, bonus, equity and total, the count of Comp Points and Users. Some buckets are hidden with a clear reason ("fewer than 3 Comp Points"). A way to compare one recruiter's band against the bucket. The user's Floor may appear only as a private marker visible to them, labelled as private.

## Data

London-centric, GBP, realistic for senior and staff engineers in 2026: base £95k to £210k, bonus 0 to 30%, equity £0 to £150k a year, total £110k to £400k. Mix fintech, AI labs, trading firms, scale-ups, big tech. Use plausible company names (real company names are fine for a mock). Use made-up recruiter names and agencies. Write mail text like real recruiter mail: a bit pushy, vague on pay. The Probe Reply is plain, short, dry, first person, no flattery, and never states the user's own pay or Floor.

## Quality bar

- Follow the frontend-design guidance: one bold, coherent aesthetic direction, a distinctive font pairing (never Inter, Roboto, Arial, Space Grotesk or system fonts), a committed palette with CSS variables, purposeful motion, real atmosphere. No purple-on-white gradients, no generic dashboard template look.
- It must be usable: clear hierarchy, Approval actions impossible to miss, readable numbers (tabular figures), WCAG AA contrast, visible focus states, no text overflow at 1440x900 or at 390x844.
- Phone (390px wide): Inbox must work as a list then a thread view (or another clear pattern), with Send, Edit, Ignore reachable by thumb.
- No console errors.
