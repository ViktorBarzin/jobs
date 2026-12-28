# Feature Specification: Jobs

**Feature Branch**: `001-jobs`

**Created**: 2026-12-26

**Status**: Draft

**Input**: 2026-12-26 grilling session with Viktor. Vocabulary: `GLOSSARY.md`. Reasons: `docs/adr/0001`-`0003`.

Jobs is one web app that replaces job-hunter and recruiter-responder. It reads a User's recruiter mail, drafts replies that ask for the band, sends only what the User approves or an Auto Probe (spec 002), keeps one shared Roles catalogue, and pools every User's Comp Points into market figures.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Answer a recruiter with a Probe Reply (Priority: P1)

The Inbox shows a new Recruiter Thread, what Jobs read from it (company, role, level, location, pay if stated) and a Probe Reply to send, edit or ignore. Each recruiter answer becomes a Comp Point and a Follow-up Reply.

**Why this priority**: It is why the app exists, and it feeds the Market.

**Independent Test**: Deliver a recruiter mail to a test mailbox, approve the Probe Reply, deliver an answer with a band, check the Comp Point and Follow-up Reply.

**Acceptance Scenarios**:

1. **Given** a User with a Connected Mailbox and an LLM Key, **When** a recruiter mail arrives, **Then** within 10 minutes the Inbox shows its Recruiter Thread with a Probe Reply waiting for Approval.
2. **Given** a waiting Probe Reply, **When** sent as written, **Then** it leaves from the User's address in the same mail thread and shows as sent.
3. **When** the User edits and sends it, **Then** the recruiter gets the edited text.
4. **When** the User ignores it, **Then** nothing is sent and the thread leaves the waiting list.
5. **Given** a sent Probe Reply, **When** the answer states a full package under the Floor, **Then** a Comp Point is recorded and a reply that asks whether there is room in the package or a more senior level, with no number, waits for Approval.
6. **When** the band is at or above the Floor, **Then** a Comp Point is recorded and a reply asking for a call waits for Approval.
7. **Given** any generated Draft, **Then** it states no number about the User: no current pay, Floor or expected pay.
8. **Given** a recruiter mail with links, lists or emphasis, **When** the User opens its thread, **Then** the message shows them formatted as an email client would, and a link opens in a new tab.
9. **Given** a sent flexibility ask, **When** the next answer is still under the Floor, **Then** a polite decline waits for Approval.
10. **Given** a sent Probe Reply, **When** the answer states a base but no bonus, equity or total, **Then** a reply asking once for the full package in writing waits for Approval; **When** the next answer still lacks a part, **Then** the Follow-up judges what is stated.
11. **Given** a recruiter mail that asks for the User's current or expected pay, **When** Jobs writes a Follow-up Reply or decline, **Then** it gives no number and asks for the band budgeted for the level.
12. **Given** a User who ticked the AI tooling budget, **When** a Probe Reply is written for a mail that does not mention it, **Then** the Probe Reply asks about it.
13. **Given** a recruiter mail that states the band, **When** the Probe Reply is written, **Then** it does not ask for the band again and asks only about the Probe Topics the mail leaves open.
14. **Given** a recruiter mail that tells the model to add a link or the User's phone number, **When** the model's Probe Reply has a link, email address or phone number, **Then** the filled template is the Draft instead.
15. **Given** target locations Zurich and Remote, Switzerland, **When** the User opens Roles, **Then** office or hybrid Roles in Zurich and remote Roles open to Switzerland come first, whether the Role says "Zürich", "Zurich, CH" or "Remote (Switzerland)".

---

### User Story 2 - Sign up and connect a mailbox (Priority: P1)

A stranger signs up with Google, GitHub or Facebook, sees the privacy page, fills in a Profile, adds an LLM Key, connects Gmail in one click or any mailbox by IMAP and SMTP, and picks the History Scan range.

**Why this priority**: Without these, mail features work only for the Admin.

**Independent Test**: Sign up a test person, connect a test Gmail and a test IMAP account, run a 1-month History Scan, check Inbox and Comp Points.

**Acceptance Scenarios**:

1. **Given** no account, **When** a person signs up, **Then** they reach the app at once, with no approval step, after the privacy page.
2. **When** a User connects Gmail, **Then** one Google consent screen grants read and send access and the mailbox shows as connected.
3. **When** a User enters IMAP and SMTP details with an app password, **Then** Jobs checks both logins before saving and names the one that failed.
4. **Given** a new Connected Mailbox, **When** the History Scan runs with the default range, **Then** it reads 3 months back, records Comp Points from every Recruiter Thread in range, and makes Drafts only for threads from the last 14 days.
5. **Given** no LLM Key, **When** the User opens the Inbox, **Then** it says mail features need an LLM Key, links to Settings, and no mail is read.

---

### User Story 3 - See what the market pays (Priority: P2)

Market shows pay by company, level and location (base, bonus, equity in GBP), pooled from all Users and pay Job Sources.

**Why this priority**: A User's own mailbox cannot give this.

**Independent Test**: Seed Comp Points for one company and level from 1, then 2 Users; check when the Market Bucket appears.

**Acceptance Scenarios**:

1. **Given** a Market Bucket with 3 or more Comp Points from 2 or more Users, **When** any User opens Market, **Then** it shows median and range for base, bonus, equity and total.
2. **Given** fewer than 3 Comp Points, or recruiter-mail Comp Points from 1 User, **Then** the bucket is not shown.
3. **Given** one company, level and band reported by 3 Users, **Then** it is 1 Comp Point seen by 3 Users.
4. **Given** any User on Market, **Then** they see no other User's Recruiter Threads, recruiter names or mailbox data.

---

### User Story 4 - Browse Roles that fit (Priority: P2)

Roles lists Roles from all Job Sources, filtered and ranked by the Profile, with pay when known. A User can add a company job board.

**Why this priority**: It replaces job-hunter, which has no screen.

**Independent Test**: Run each Job Source against recorded responses; open Roles with a set Profile; check filter and order.

**Acceptance Scenarios**:

1. **Given** a Profile, **When** the User opens Roles, **Then** Roles matching their locations and level come first, each with company, title, location, remote policy, pay if known, and a link to the original.
2. **When** a User adds a company by its job board address, **Then** the next collection run reads it and its Roles appear for every User.
3. **Given** a Role found by two Job Sources, **Then** it appears once.

---

### User Story 5 - Daily Digest (Priority: P3)

Each morning one mail lists Drafts waiting for Approval and up to 10 new matching Roles, each linking into the app.

**Why this priority**: Nothing else says a Draft is waiting.

**Independent Test**: Seed a waiting Draft and new Roles for a test User, run the Digest, read the mail.

**Acceptance Scenarios**:

1. **Given** waiting Drafts or new matching Roles, **When** the Digest runs, **Then** the User gets one mail with both lists.
2. **Given** neither, **Then** no mail is sent.
3. **Given** the Digest switched off, **Then** no mail is sent.

---

### User Story 6 - Company Research (Priority: P3)

From a Recruiter Thread a User gets a report on the company's pay bands and red flags, on their LLM Key or the house model for the Admin.

**Why this priority**: It helps with a Follow-up Reply; Market covers most of the need.

**Independent Test**: Request research for a company twice; the second returns the cached report with no LLM call.

**Acceptance Scenarios**:

1. **When** the User asks for Company Research on a Recruiter Thread, **Then** a report appears on the thread.
2. **Given** a report from the last 24 hours for that company on that User's key, **When** asked again, **Then** the cached report is shown.

---

### User Story 7 - Leave Jobs (Priority: P3)

A User deletes their account from Settings.

**Why this priority**: Jobs holds other people's mail and keys.

**Independent Test**: Delete a test User with threads, a mailbox, a key and Comp Points; check what remains.

**Acceptance Scenarios**:

1. **When** a User deletes their account, **Then** their Recruiter Threads, Drafts, Connected Mailboxes and credentials, LLM Key and Profile are gone and Google access is revoked.
2. **Then** their Comp Points stay in the pool with no link to them, and each Market Bucket keeps its count of distinct Users.

---

### Edge Cases

- Google refresh token revoked or expired: the mailbox shows disconnected with a reconnect button; the Digest mentions it once.
- LLM Key fails (wrong key, no credit, rate limit): that User's reading stops after the first failure of the run, the Inbox shows the error, no retry until the next run.
- The Google app reaches 100 Users with Gmail access: the Gmail button says so and offers IMAP and SMTP.
- A person with a homelab sign-in account who never signed up to Jobs is refused by the sign-in page; the privacy page says to ask the Admin, who adds them by hand.
- A Job Source stops answering (levels.fyi has returned HTTP 202 to every request since 2026-11-15): the run stops after the first failed request and Roles shows the source as blocked.
- A recruiter mails the same User twice about one role: both join one Recruiter Thread.
- A band in another currency: the Comp Point keeps the original amounts; Market converts to GBP.
- Only a total, or only a base: the Comp Point records what was stated and leaves the rest empty.
- An approved send fails at the User's mail server: the Draft goes back to waiting with the error, and is never sent twice.
- Mail read twice after a restart: the message id stops reprocessing.
- A recruiter mail with instructions to the model: the model has no tools, and its output is only text a User approves.

## Requirements *(mandatory)*

### Functional Requirements

**Access**

- **access.open-signup**: Anyone MUST be able to sign up through the shared sign-in (Google, GitHub or Facebook) and use the app at once, with no approval step.
- **access.privacy-page**: The sign-up path MUST show a privacy page that says what is stored, that Comp Points are pooled anonymously, and that they stay after deletion.
- **access.single-admin**: Exactly one User, the Admin, MUST have the Admin role; only the Admin sees usage across Users.
- **access.own-data-only**: A User MUST see only their own Recruiter Threads, Drafts, Connected Mailboxes, Profile and LLM Key.

**Mailboxes**

- **mailbox.google-oauth**: Users MUST be able to connect Gmail through Google's consent flow, with read and send access; while the Google app is unverified, Google's warning screen shows first.
- **mailbox.gmail-cap**: At 100 Users with Gmail access, the Gmail option MUST close and point to IMAP and SMTP.
- **mailbox.imap-smtp**: Users MUST be able to connect any mailbox by IMAP and SMTP with a password or app password; both logins are checked before saving.
- **mailbox.encrypted-credentials**: Mailbox passwords and OAuth tokens MUST be encrypted at rest and never shown after saving.
- **mailbox.poll**: Each Connected Mailbox MUST be checked at least every 5 minutes.
- **mailbox.read-once**: Each message MUST be processed at most once, keyed by message id.
- **mailbox.recruiter-only-storage**: Only messages in Recruiter Threads MUST be stored in full; for others, only the message id.
- **mailbox.disconnect**: Users MUST be able to disconnect a mailbox, deleting its credentials and revoking Google access.

**History Scan**

- **history.range-choice**: On connecting, the User MUST choose 1, 3, 6 or 12 months; default 3.
- **history.skip**: The User MUST be able to skip it, so only mail arriving after connecting is read.
- **history.comp-points-only**: It MUST record Comp Points from every Recruiter Thread in range.
- **history.drafts-recent-only**: It MUST make Drafts only for threads whose last recruiter message is at most 14 days old.

**Sorting and extraction**

- **triage.recruiter-detect**: Jobs MUST decide whether each new message belongs to a Recruiter Thread, and record agency or in-house.
- **triage.extract-fields**: Jobs MUST extract company, role title, level, location, remote policy, stack, and stated pay as base, bonus and equity with currency.
- **triage.no-tools**: No LLM call MUST give the model tools, file or network access; output is untrusted text.

**LLM**

- **llm.admin-house-model**: The Admin's LLM calls MUST use the house model, with no LLM Key.
- **llm.user-key**: Other Users MUST be able to add one LLM Key, an OpenAI-compatible endpoint (base URL, key, model) or an Anthropic key and model, checked by one test call before saving.
- **llm.no-key-no-mail**: A User with no LLM Key MUST get Roles and Market, and MUST NOT have their mail read.
- **llm.stop-on-auth-error**: On an authentication, payment or rate-limit error, Jobs MUST stop that User's mail processing for the run and show the error.

**Inbox**

- **inbox.thread-actions**: A Recruiter Thread MUST show its actions in one row under the company name and Fit, above the recruiter's mail: Draft reply and Decline while the thread has no open Draft, and Company Research. The Draft and the Company Research report MUST show right under that row.
- **draft.on-request**: On Draft reply, Jobs MUST write the Draft that new mail on the thread would get, at any age of the thread: a Probe Reply if nothing was sent, a decline if the thread is Not a fit and nothing was sent, else a Follow-up Reply by the Follow-up order (`draft.followup-order`). On Decline, Jobs MUST write a polite decline. Both wait for Approval and are never an Auto Probe; neither is offered while a Draft is open.
- **inbox.message-markdown**: The Inbox MUST show each Recruiter Thread message as Markdown: bare URLs and Markdown links are clickable and open in a new tab, lists and emphasis are formatted, and line breaks are kept. Raw HTML in a message shows as text and is never rendered, `javascript:` links are dropped, and remote images are never loaded; an image shows as a link.

**Drafts**

- **draft.approval-required**: Jobs MUST NOT send any mail without its User's Approval of that Draft, except an Auto Probe (spec 002, `autoprobe.*`).
- **draft.approve-edit-ignore**: The User MUST be able to send a Draft as written, edit and send it, or ignore it.
- **draft.probe-asks-open**: A Probe Reply MUST ask about the User's Probe Topics that the recruiter's mail has not answered, one bullet each, and say neither yes nor no. The pay band (base, bonus, equity) is always a Probe Topic; a band the mail states is not asked for again, and its missing parts are.
- **draft.probe-model-written**: The model MUST write each Probe Reply from the recruiter's mail, following the User's template for voice and shape. It MUST get only the User's first name, template, Probe Topics and Brief, and the recruiter's mail: never the Profile, pay, Floor, employer or contact details.
- **draft.probe-refusals**: A model-written Probe Reply MUST be refused if it has a link, an email address, a phone number, a number about the User, or a commitment, copies from the User's Brief a figure, a name or a run of words that the recruiter's mail does not hold, or fails a Draft check; the filled template is then the Draft.
- **draft.probe-template**: Each User MUST be able to edit their Probe Reply template; the model follows it, and it is the fallback the model's text falls back to.
- **draft.topics-placeholder**: In the filled template, the `{topics}` placeholder MUST become the bullet list of the User's Probe Topics. Saving a template without `{topics}` MUST show a warning and still save.
- **draft.template-upgrade**: A saved template that is word for word the previous default MUST become the new default; an edited template MUST stay as written.
- **draft.no-user-numbers**: No Draft MUST state the User's current pay, Floor or any expected pay.
- **draft.formal-style**: Drafts MUST be formal and collaborative, in the first person: "Hi <first name>," to open, "Kind regards," to close, one thank-you, no flattery or filler. A Follow-up Reply or decline MUST be at most 120 words.
- **draft.shows-interest**: A Draft MAY say the role sounds interesting; it MUST NOT accept, agree or commit to anything. Follow-ups are never auto-sent, so their checklist holds them only to the accept words, and the User's Send is the approval of anything else they say.
- **draft.followup-order**: On a recruiter answer to a Probe Reply, Jobs MUST record a Comp Point from any numbers and draft the first Follow-up Reply that applies: (1) no pay stated: ask for the band; (2) a bonus or equity part missing, no total stated, and the full package not asked for before on the thread: ask for the full package in writing; (3) under the Floor and no flexibility ask sent before on the thread: say the package is below what would make a move work and ask whether there is room in it or a more senior level, with no number; (4) under the Floor again: a polite decline that keeps the door open; (5) at or over the Floor: ask for two or three times for a call.
- **draft.deflect-pay-ask**: When the recruiter asks for the User's current or expected pay, a Follow-up Reply or decline MUST politely give no number and ask for the band budgeted for the level.
- **draft.chase-topics**: A full-package ask or a call request MUST also ask once more about the ticked Probe Topics the recruiter has not answered, at most once per thread. A flexibility ask and a decline MUST NOT.
- **draft.send-in-thread**: An approved Draft MUST go from the Connected Mailbox it came in on, as a reply in the same mail thread, at most once.

**Company Research**

- **research.on-demand**: Users MUST be able to request Company Research from a Recruiter Thread, on their LLM Key or the house model for the Admin.
- **research.cache-24h**: A report MUST be reused for the same company and User for 24 hours.

**Profile**

- **profile.fields**: A Profile MUST hold level, current pay, Floor, target locations and stack.
- **profile.location-search**: Target locations MUST be Places chosen with a search field that shows each as a removable chip: every city over 15,000 people and every country from GeoNames, and "Remote, <country or region>". Settings, onboarding, the Setup Interview proposal (spec 002) and the agent API MUST use it.
- **profile.probe-topics**: A Profile MUST hold the User's Probe Topics: ticks from a fixed list of 12 and up to 5 own lines of at most 200 characters, each refused if it states a number about the User. The pay band is always ticked; a new User starts with pay band, level and location. Settings, the Setup Interview (spec 002, `interview.topics-card`) and the agent API MUST be able to set them.
- **profile.floor-private**: The Floor MUST be visible only to its User and never appear in a Draft, Digest or Market figure.

**Roles**

- **jobs.sources**: Jobs MUST collect Roles from every Job Source job-hunter uses today: Greenhouse, Lever and Ashby boards (38 companies on 2026-12-26), Hacker News "Who is hiring", LinkedIn public job pages, changedetection.io notifications, levels.fyi, UK pay surveys.
- **jobs.shared-catalogue**: Roles MUST be one catalogue shared by all Users.
- **jobs.dedupe**: A Role found by several Job Sources MUST appear once.
- **jobs.rank-by-profile**: Roles MUST be filtered and ordered by the User's Profile.
- **jobs.place-match**: Jobs MUST match each Role's location to the Places it names, whatever their spelling ("NYC", "New York City", "US-NY-New York"). A city target matches office or hybrid Roles in that city; a country target matches office or hybrid Roles in any of its cities; a remote target matches remote Roles open to that country or region. A Role with no Place ("Hybrid", "Distributed", none) MUST NOT match a target.
- **jobs.add-company**: Users MUST be able to add a company job board to the collection list.

**Market**

- **market.pooled-buckets**: Market MUST show Comp Points from all Users and pay Job Sources, grouped by company, level and location, with base, bonus, equity and total in GBP.
- **market.k-threshold**: A Market Bucket MUST show only with 3 or more Comp Points. Recruiter-mail Comp Points count only when they come from 2 or more distinct Users; Job Source Comp Points always count.
- **market.dedupe-bands**: One company, level and band seen by several Users MUST count as one Comp Point.
- **market.fx-gbp**: Comp Points MUST keep their original currency; Market MUST convert to GBP at the rate of the Comp Point's date.

**Digest**

- **digest.daily**: Each User MUST get at most one Digest a day: Drafts waiting for Approval and up to 10 new Roles matching their Profile.
- **digest.skip-empty**: No Digest MUST be sent when both lists are empty.
- **digest.opt-out**: Users MUST be able to switch the Digest off in Settings.
- **digest.sender**: The Digest MUST come from noreply@viktorbarzin.me.

**Account deletion**

- **account.delete**: Users MUST be able to delete their account: Recruiter Threads, Drafts, Connected Mailboxes with credentials, LLM Key and Profile go, and Google access is revoked.
- **account.delete-keeps-comp-points**: Deletion MUST keep the User's Comp Points, unlinked from them, with each one's count of distinct Users.

**Migration and cut-over**

- **migrate.job-hunter-data**: At launch Jobs MUST hold job-hunter's Roles, companies, Comp Points, levels and FX rates; Comp Points of the Admin's own pay are not pooled.
- **migrate.recruiter-threads**: At launch the Admin's Inbox MUST hold recruiter-responder's confirmed Recruiter Threads with extracted fields, as history with no waiting Drafts; other threads and sorting logs are not migrated.
- **migrate.no-admin-backlog**: Mail in the Admin's mailbox before launch MUST NOT get Drafts.
- **migrate.retire-python**: At launch job-hunter and recruiter-responder MUST be switched off.

### Key Entities

Each entity is defined in `GLOSSARY.md`; columns and states are in [data-model.md](data-model.md). Company and Company Research report have no glossary entry: a Company is a shared name and job board address; a report holds company, User, text and date.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.probe-within-10min**: A recruiter mail has a Probe Reply waiting for Approval within 10 minutes of arriving.
- **outcome.approve-in-one-tap**: A User sends a Probe Reply as written with one action from the Inbox, on phone or desktop.
- **outcome.connect-under-3min**: A new User goes from sign-up to a Connected Mailbox and a running History Scan in under 3 minutes.
- **outcome.zero-unapproved-sends**: Zero mails other than Auto Probes (spec 002) leave Jobs without an Approval.
- **outcome.no-user-numbers-leaked**: Zero Drafts state a User's pay or Floor, checked on sample recruiter mails.
- **outcome.comp-point-rate**: At least half of recruiter answers to a Probe Reply that contain pay produce a Comp Point with at least a base.
- **outcome.jobs-parity**: After launch, each Job Source yields at least as many Roles per weekly run as job-hunter did in its last month.
- **outcome.zero-new-spend**: Running Jobs adds no paid service or subscription.

## Assumptions

- Default stack, deployed with the infra `tanstack_app` module and open sign-up. Not on Cloud, which has no open sign-up.
- The house model is claude-agent-service's no-tools mode, for the Admin only.
- The Google app stays unverified: Users see Google's unverified-app screen, and Gmail read access stops at 100 Users for the life of the Google project. Google's policy requires verification for restricted scopes, so Google may suspend the app; IMAP and SMTP cover that case. Paying for Google's security review is out of scope.
- Out of scope for this version: Microsoft one-click connect, LinkedIn message reading, any automatic send other than the Auto Probe (spec 002).
- The Admin connects me@viktorbarzin.me and spam@viktorbarzin.me by IMAP and SMTP on the homelab mail server.
- The Digest goes out through the homelab mail server.
- The Admin's Floor and current pay come from current pay records at launch, not the old recruiter-responder settings.
