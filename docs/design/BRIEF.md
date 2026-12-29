# Design mock brief: Jobs

This brief produced the design mocks. On 2026-12-26 Viktor chose Tide (`docs/design/tide/index.html`, by Codex GPT-6.3 Astra) over eight other directions. On 2026-12-28 the app moved to the shared `@viktorbarzin/ui` theme and App shell; Tide's layouts stay, its palette and fonts do not. Each mock was one static, clickable `index.html` with fake data: inline CSS and JS, Google Fonts allowed, no build step, frameworks or external images.

## The product

Jobs (jobs.viktorbarzin.me) helps a senior software engineer handle recruiter outreach and read the job market. Use the `GLOSSARY.md` words exactly: Recruiter Thread, Draft, Probe Reply, Follow-up Reply, Approval, Comp Point, Market Bucket, Floor, Profile, Connected Mailbox, Role, Job Source, Digest, Company Research.

Core loop: Jobs reads recruiter mail, extracts company, role, level, location, remote policy, stack and pay, and writes a Probe Reply asking for the pay band, level, location, remote policy and team. Nothing is sent until the user picks **Send**, **Edit** or **Ignore**. An answer with numbers records a Comp Point and drafts a Follow-up Reply: decline under the private Floor, ask for a call above it. Comp Points from all users pool into Market. Users approve mostly on an iPhone, so the phone Inbox matters as much as desktop.

## Screens (one page, client-side tabs)

Tab comes from the URL hash `#inbox`, `#roles`, `#market` (default `#inbox`) and updates it. A Settings tab is optional and not judged.

1. **Inbox**: about 7 Recruiter Threads. Row: company, role, recruiter and agency or in-house, age, state (Draft waiting, Replied, Ignored, Follow-up waiting). An open thread shows the mail, extracted fields (Role, Level, Location, Remote, Stack, Comp; Comp always shown, "not stated" when missing) and the Probe Reply Draft with Send, Edit, Ignore. One thread has a Follow-up Reply and a recorded Comp Point. "N Drafts waiting" is obvious.
2. **Roles**: about 12 shared openings ranked for the Profile. Filters: location, level, remote, has pay. Row: company, title, location, remote policy, level, pay if known, Job Source (Greenhouse, Lever, Ashby, HN Who's Hiring, LinkedIn), age, link. One Job Source blocked ("levels.fyi: blocked since 15 Nov").
3. **Market**: pay by company, level and location in GBP. Each Market Bucket: median and range of base, bonus, equity and total, counts of Comp Points and Users. Some buckets hidden with a reason ("fewer than 3 Comp Points"). A way to compare a recruiter's band to the bucket. The Floor appears only as a marker labelled private.

## Data

London, GBP, senior and staff engineers in 2026: base £95k to £210k, bonus 0 to 30%, equity £0 to £150k a year, total £110k to £400k. Fintech, AI labs, trading firms, scale-ups, big tech; real company names are fine. Made-up recruiters and agencies. Recruiter mail is a bit pushy and vague on pay. The Probe Reply is plain, short, dry, first person, no flattery, and never states the user's pay or Floor.

## Quality bar

- Follow the frontend-design guidance: one bold direction, a distinctive font pairing (never Inter, Roboto, Arial, Space Grotesk or system fonts), a committed palette in CSS variables, purposeful motion. No purple-on-white gradients or generic dashboard look.
- Usable: clear hierarchy, Approval actions impossible to miss, tabular figures, WCAG AA contrast, visible focus, no overflow at 1440x900 or 390x844.
- Phone (390px): Inbox works as list then thread view, or another clear pattern, with Send, Edit, Ignore in thumb reach.
- No console errors.
