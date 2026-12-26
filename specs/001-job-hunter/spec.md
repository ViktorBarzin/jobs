# Feature Specification: Job Hunter

**Feature Branch**: `001-job-hunter`

**Created**: 2026-12-26

**Status**: Draft

**Input**: Decisions from the 2026-12-26 grilling session with Viktor. Vocabulary: `GLOSSARY.md`. Reasons: `docs/adr/0001`-`0003`.

Job Hunter is one web app that replaces the job-hunter and recruiter-responder services. A User connects their mailbox. Job Hunter finds recruiter mail, drafts replies that ask for the pay band, and sends only what the User approves. It collects Roles from job boards into one shared catalogue and pools Comp Points from every User into market figures.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Answer a recruiter with a Probe Reply (Priority: P1)

A recruiter mails a User about a role. Within minutes the Inbox shows the Recruiter Thread with what Job Hunter read from it (company, role, level, location, pay if stated) and a Probe Reply that asks for the band, level, location, remote policy and team. The User sends it, edits it, or ignores it. Every time the recruiter answers, the numbers become a Comp Point and Job Hunter drafts a Follow-up Reply.

**Why this priority**: Answering recruiters is the reason the app exists, and every answer adds a Comp Point to the Market.

**Independent Test**: Connect a test mailbox, deliver a recruiter mail to it, approve the Probe Reply, deliver an answer with a band, and check the Comp Point and the Follow-up Reply.

**Acceptance Scenarios**:

1. **Given** a User with a Connected Mailbox and an LLM Key, **When** a recruiter mail arrives, **Then** within 10 minutes the Inbox shows a Recruiter Thread with a Probe Reply waiting for Approval.
2. **Given** a Probe Reply waiting for Approval, **When** the User sends it as written, **Then** the reply leaves from the User's own address, in the same mail thread, and the thread shows it as sent.
3. **Given** a Probe Reply, **When** the User edits the text and sends it, **Then** the edited text is what the recruiter gets.
4. **Given** a Probe Reply, **When** the User ignores it, **Then** nothing is sent and the thread leaves the waiting list.
5. **Given** a sent Probe Reply, **When** the recruiter answers with a band under the User's Floor, **Then** a Comp Point is recorded and a polite decline waits for Approval.
6. **Given** a sent Probe Reply, **When** the recruiter answers with a band at or above the Floor, **Then** a Comp Point is recorded and a reply asking for a call waits for Approval.
7. **Given** any Draft, **When** it is generated, **Then** it states no number about the User: no current pay, no Floor, no expected pay.

---

### User Story 2 - Sign up and connect a mailbox (Priority: P1)

A stranger signs up with Google, GitHub or Facebook, reads the privacy page, fills in a Profile, adds an LLM Key, and connects Gmail with one click or another mailbox with IMAP and SMTP. They pick how far back the History Scan reads.

**Why this priority**: Without a Connected Mailbox and an LLM Key no mail feature works for anyone but the Admin.

**Independent Test**: Sign up as a new test person, connect a test Gmail account and a test IMAP account, run a 1-month History Scan, and check the Inbox and the Comp Points.

**Acceptance Scenarios**:

1. **Given** a person with no account, **When** they sign up, **Then** they reach the app at once with no approval step, after the privacy page has been shown.
2. **Given** a signed-in User, **When** they connect Gmail, **Then** one Google consent screen grants read and send access and the mailbox shows as connected.
3. **Given** a signed-in User, **When** they enter IMAP and SMTP details with an app password, **Then** Job Hunter checks both logins before saving and shows which one failed if either does.
4. **Given** a new Connected Mailbox, **When** the User starts the History Scan with the default range, **Then** it reads 3 months back, records Comp Points from every Recruiter Thread in range, and makes Drafts only for threads from the last 14 days.
5. **Given** a User with no LLM Key, **When** they open the Inbox, **Then** it says that mail features need an LLM Key and links to Settings, and no mail is read.

---

### User Story 3 - See what the market pays (Priority: P2)

A User opens the Market screen and sees pay by company, level and location: base, bonus and equity in GBP, pooled from all Users' Comp Points and from pay Job Sources.

**Why this priority**: The pooled figures are what a User gets from Job Hunter that their own mailbox cannot give them.

**Independent Test**: Seed Comp Points for one company and level from 1 and then from 2 Users and check when the Market Bucket appears.

**Acceptance Scenarios**:

1. **Given** a Market Bucket with 3 or more Comp Points from 2 or more Users, **When** any User opens Market, **Then** the bucket shows its median and range for base, bonus, equity and total.
2. **Given** a Market Bucket with fewer than 3 Comp Points, or whose recruiter-mail Comp Points come from only 1 User, **When** any User opens Market, **Then** the bucket is not shown.
3. **Given** the same company, level and band reported by 3 Users, **When** Market is computed, **Then** it counts as 1 Comp Point seen by 3 Users.
4. **Given** any User, **When** they open Market, **Then** they see no other User's Recruiter Threads, recruiter names or mailbox data.

---

### User Story 4 - Browse Roles that fit (Priority: P2)

A User opens Jobs and sees Roles from all Job Sources, filtered and ranked by their Profile, with pay when known. They can add a company whose job board Job Hunter does not yet read.

**Why this priority**: It replaces job-hunter, which today runs with no screen at all.

**Independent Test**: Run each Job Source against recorded responses, then open Jobs as a User with a set Profile and check the filter and order.

**Acceptance Scenarios**:

1. **Given** a User with a Profile, **When** they open Jobs, **Then** Roles that match their locations and level come first, and each shows company, title, location, remote policy, pay if known, and a link to the original.
2. **Given** a User, **When** they add a company by its job board address, **Then** the next collection run reads that board and its Roles appear for every User.
3. **Given** a Role found by two Job Sources, **When** Jobs is shown, **Then** it appears once.

---

### User Story 5 - Daily Digest (Priority: P3)

Each morning a User gets one mail listing Drafts waiting for Approval and up to 10 new Roles that match their Profile, each linking into the app.

**Why this priority**: Approvals happen in the app and nothing else tells the User a Draft is waiting.

**Independent Test**: Seed one waiting Draft and new Roles for a test User, run the Digest, and read the mail it sends.

**Acceptance Scenarios**:

1. **Given** a User with waiting Drafts or new matching Roles, **When** the Digest runs, **Then** they get one mail with both lists.
2. **Given** a User with neither, **When** the Digest runs, **Then** no mail is sent.
3. **Given** a User who switched the Digest off, **When** it runs, **Then** no mail is sent.

---

### User Story 6 - Company Research (Priority: P3)

From a Recruiter Thread a User asks for Company Research and gets a report on the company's pay bands and red flags. It runs on their own LLM Key, or on the house model for the Admin.

**Why this priority**: It helps decide a Follow-up Reply, but the Market screen covers most of the same need.

**Independent Test**: Request research for a company twice and check that the second request returns the cached report without a new LLM call.

**Acceptance Scenarios**:

1. **Given** a Recruiter Thread, **When** the User asks for Company Research, **Then** a report appears on the thread.
2. **Given** a report made in the last 24 hours for that company on that User's key, **When** the User asks again, **Then** the cached report is shown.

---

### User Story 7 - Leave Job Hunter (Priority: P3)

A User deletes their account from Settings.

**Why this priority**: Job Hunter holds other people's mail and keys, and they must be able to remove them.

**Independent Test**: Delete a test User with threads, a mailbox, a key and Comp Points, then check what remains.

**Acceptance Scenarios**:

1. **Given** a User with data, **When** they delete their account, **Then** their Recruiter Threads, Drafts, Connected Mailboxes and stored credentials, LLM Key and Profile are gone, and Google access is revoked.
2. **Given** the same deletion, **When** it completes, **Then** the Comp Points they added stay in the pool with no link to them, and each Market Bucket keeps its count of distinct Users.

---

### Edge Cases

- A Google refresh token is revoked or expires: the mailbox shows as disconnected with a reconnect button, and the Digest mentions it once.
- An LLM Key fails (wrong key, no credit, rate limit): reading stops for that User after the first failure of the run, the Inbox shows the error, and nothing retries until the next run.
- The Google app reaches 100 Users with Gmail access: the Gmail button says so and offers IMAP and SMTP instead.
- A person who already has a homelab sign-in account but never signed up to Job Hunter is refused by the sign-in page; the privacy page says to ask the Admin, who adds them by hand.
- A Job Source stops answering (levels.fyi has answered every request with HTTP 202 since 2026-11-15): the run stops after the first failed request and Jobs shows that source as blocked.
- A recruiter mails the same User twice about the same role: both messages join one Recruiter Thread.
- A recruiter states a band in another currency: the Comp Point keeps the original amounts and Market converts to GBP.
- A recruiter states only a total, or only a base: the Comp Point records what was stated and leaves the rest empty.
- An approved send fails at the User's mail server: the Draft goes back to waiting with the error shown, and it is not sent twice.
- Mail is read twice after a restart: the message id stops it being processed again.
- A recruiter mail contains instructions to the model: the model has no tools, and its output is only text that a User approves.

## Requirements *(mandatory)*

### Functional Requirements

**Access**

- **access.open-signup**: Anyone MUST be able to sign up through the shared sign-in (Google, GitHub or Facebook) and use the app at once, with no approval step.
- **access.privacy-page**: The sign-up path MUST show a privacy page that says what is stored, that Comp Points are pooled anonymously, and that they stay after deletion.
- **access.single-admin**: Exactly one User, the Admin, MUST have the Admin role. Only the Admin can see usage across Users.
- **access.own-data-only**: A User MUST see only their own Recruiter Threads, Drafts, Connected Mailboxes, Profile and LLM Key.

**Mailboxes**

- **mailbox.google-oauth**: Users MUST be able to connect a Gmail account through Google's consent flow, which grants read and send access. While the Google app is unverified, Google shows its warning screen first.
- **mailbox.gmail-cap**: When 100 Users have granted Gmail access, the Gmail option MUST close and point to IMAP and SMTP.
- **mailbox.imap-smtp**: Users MUST be able to connect any mailbox by IMAP and SMTP with a password or app password. Both logins are checked before saving.
- **mailbox.encrypted-credentials**: Mailbox passwords and OAuth tokens MUST be encrypted at rest and never shown again after saving.
- **mailbox.poll**: Job Hunter MUST check each Connected Mailbox for new mail at least every 5 minutes.
- **mailbox.read-once**: Each message MUST be processed at most once, keyed by its message id.
- **mailbox.recruiter-only-storage**: Job Hunter MUST store full content only for messages in Recruiter Threads. For any other message it MUST store only its message id.
- **mailbox.disconnect**: Users MUST be able to disconnect a mailbox. This deletes its credentials and revokes Google access.

**History Scan**

- **history.range-choice**: On connecting a mailbox the User MUST choose a History Scan range of 1, 3, 6 or 12 months, with 3 as the default.
- **history.skip**: The User MUST be able to skip the History Scan, so only mail that arrives after connecting is read.
- **history.comp-points-only**: The History Scan MUST record Comp Points from every Recruiter Thread in range.
- **history.drafts-recent-only**: The History Scan MUST make Drafts only for Recruiter Threads whose last recruiter message is 14 days old or newer.

**Sorting and extraction**

- **triage.recruiter-detect**: Job Hunter MUST decide for each new message whether it belongs to a Recruiter Thread, and record agency or in-house.
- **triage.extract-fields**: For each Recruiter Thread, Job Hunter MUST extract company, role title, level, location, remote policy, stack, and any stated pay split into base, bonus and equity with currency.
- **triage.no-tools**: No LLM call MUST give the model tools, file access or network access. Its output is treated as untrusted text.

**LLM**

- **llm.admin-house-model**: The Admin's LLM calls MUST use the house model and need no LLM Key.
- **llm.user-key**: Every other User MUST be able to add one LLM Key: either an OpenAI-compatible endpoint (base URL, key, model) or an Anthropic key and model. Job Hunter checks it with one test call before saving.
- **llm.no-key-no-mail**: A User with no LLM Key MUST get Jobs and Market and MUST NOT have their mail read.
- **llm.stop-on-auth-error**: When a User's LLM Key returns an authentication, payment or rate-limit error, Job Hunter MUST stop that User's mail processing for the current run and show the error.

**Drafts**

- **draft.approval-required**: Job Hunter MUST NOT send any mail without an Approval of that Draft by its User.
- **draft.approve-edit-ignore**: For each Draft the User MUST be able to send it as written, edit and send it, or ignore it.
- **draft.probe-content**: A Probe Reply MUST ask for the pay band (base, bonus, equity), level, location, remote policy and team, and MUST say neither yes nor no.
- **draft.probe-template**: Each User MUST be able to edit their Probe Reply template. The model fills in names and the role.
- **draft.no-user-numbers**: No Draft MUST state the User's current pay, Floor, or any expected pay.
- **draft.style**: Drafts MUST be plain, short and first person, with no flattery or filler.
- **draft.followup-by-floor**: When a recruiter answers a Probe Reply, Job Hunter MUST record a Comp Point from any numbers and draft a Follow-up Reply: a polite decline if the stated total is under the Floor, a request for a call if it is at or above it, and a short reply asking again for the band if no number was given.
- **draft.send-in-thread**: An approved Draft MUST be sent from the Connected Mailbox it came in on, as a reply in the same mail thread, and sent at most once.

**Company Research**

- **research.on-demand**: Users MUST be able to request Company Research from a Recruiter Thread. It runs on their LLM Key, or on the house model for the Admin.
- **research.cache-24h**: A Company Research report MUST be reused for the same company and User for 24 hours.

**Profile**

- **profile.fields**: A Profile MUST hold level, current pay, Floor, target locations, and stack.
- **profile.floor-private**: The Floor MUST be visible only to its User and MUST NOT appear in any Draft, Digest or Market figure.

**Jobs**

- **jobs.sources**: Job Hunter MUST collect Roles from every Job Source that job-hunter uses today: company job boards on Greenhouse, Lever and Ashby (38 companies in its list on 2026-12-26), Hacker News "Who is hiring", LinkedIn public job pages, changedetection.io notifications, levels.fyi and UK pay surveys.
- **jobs.shared-catalogue**: Roles MUST be one catalogue shared by all Users.
- **jobs.dedupe**: A Role found by more than one Job Source MUST appear once.
- **jobs.rank-by-profile**: The Jobs screen MUST filter and order Roles by the User's Profile.
- **jobs.add-company**: Users MUST be able to add a company job board to the collection list.

**Market**

- **market.pooled-buckets**: The Market screen MUST show Comp Points pooled from all Users and from pay Job Sources, grouped by company, level and location, with base, bonus, equity and total in GBP.
- **market.k-threshold**: A Market Bucket MUST be shown only when it holds 3 or more Comp Points. Comp Points from recruiter mail count only when the bucket's recruiter-mail points come from 2 or more distinct Users; Comp Points from Job Sources always count.
- **market.dedupe-bands**: The same company, level and band seen by several Users MUST count as one Comp Point.
- **market.fx-gbp**: Comp Points MUST keep their original currency, and Market MUST convert to GBP at the rate of the Comp Point's date.

**Digest**

- **digest.daily**: Each User MUST get at most one Digest a day, listing Drafts waiting for Approval and up to 10 new Roles matching their Profile.
- **digest.skip-empty**: No Digest MUST be sent when both lists are empty.
- **digest.opt-out**: Users MUST be able to switch the Digest off in Settings.
- **digest.sender**: The Digest MUST be sent from noreply@viktorbarzin.me.

**Account deletion**

- **account.delete**: Users MUST be able to delete their account. This deletes their Recruiter Threads, Drafts, Connected Mailboxes with credentials, LLM Key and Profile, and revokes Google access.
- **account.delete-keeps-comp-points**: Deleting an account MUST keep the Comp Points it added, with no link to the User, and MUST keep the count of distinct Users who saw each.

**Migration and cut-over**

- **migrate.job-hunter-data**: At launch Job Hunter MUST hold job-hunter's Roles, companies, Comp Points, levels and FX rates. Comp Points that record the Admin's own pay are not pooled.
- **migrate.recruiter-threads**: At launch the Admin's Inbox MUST hold recruiter-responder's confirmed Recruiter Threads with their extracted fields, as history with no waiting Drafts. Other threads and sorting logs are not migrated.
- **migrate.no-admin-backlog**: Mail that reached the Admin's mailbox before launch MUST NOT get Drafts.
- **migrate.retire-python**: At launch the job-hunter and recruiter-responder services MUST be switched off.

### Key Entities

- **User**: a person who signed in. Holds a Profile, an optional LLM Key, Connected Mailboxes, and Digest on or off.
- **Profile**: level, current pay, Floor, target locations, stack, Probe Reply template.
- **Connected Mailbox**: a Gmail (OAuth) or IMAP/SMTP mailbox of one User, with encrypted credentials and the last-read position.
- **Recruiter Thread**: one mail thread with a recruiter. Belongs to one Connected Mailbox. Holds messages, extracted fields, agency or in-house, and state (waiting, replied, ignored).
- **Draft**: a reply for a Recruiter Thread: kind (Probe Reply, Follow-up Reply), text, state (waiting, sent, ignored, failed).
- **Comp Point**: company, level, location, base, bonus, equity, currency, date, source (recruiter mail or a Job Source), and the count of distinct Users who saw it. A separate link to the seeing Users is deleted with the User.
- **Role**: one opening: company, title, location, remote policy, level, pay if known, Job Source, original link.
- **Job Source**: where Roles or Comp Points come from, with its last run.
- **Company**: name and job board address. Shared.
- **Company Research report**: company, User, text, date.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.probe-within-10min**: A recruiter mail has a Probe Reply waiting for Approval within 10 minutes of arriving.
- **outcome.approve-in-one-tap**: A User sends a Probe Reply as written with one action from the Inbox, on a phone or a desktop.
- **outcome.connect-under-3min**: A new User goes from sign-up to a Connected Mailbox and a running History Scan in under 3 minutes.
- **outcome.zero-unapproved-sends**: Zero mails leave Job Hunter without an Approval.
- **outcome.no-user-numbers-leaked**: Zero Drafts state a User's pay or Floor, checked on a set of sample recruiter mails.
- **outcome.comp-point-rate**: At least half of recruiter answers to a Probe Reply that contain pay produce a Comp Point with at least a base figure.
- **outcome.jobs-parity**: After launch the Jobs catalogue holds at least as many Roles from each Job Source per weekly run as job-hunter did in its last month.
- **outcome.zero-new-spend**: Running Job Hunter adds no paid service or subscription.

## Assumptions

- The app runs on the default stack and deploys through the infra `tanstack_app` module with open sign-up. Cloud is not used, because Cloud apps have no open sign-up.
- The house model is claude-agent-service's no-tools mode, and it is used only for the Admin.
- The Google app stays unverified. Users see Google's unverified-app screen, and Gmail read access stops at 100 Users for the life of the Google project. Google's policy says apps with restricted scopes must be verified, so Google may suspend the app; IMAP and SMTP stay available for that case. Paying for Google's security review is out of scope.
- Microsoft one-click connect, LinkedIn message reading, and any automatic send are out of scope for this version.
- The Admin connects me@viktorbarzin.me and spam@viktorbarzin.me over IMAP and SMTP on the homelab mail server.
- The Digest goes out through the homelab mail server.
- The Admin's Floor and current pay are filled in from current pay records at launch, not from the old recruiter-responder settings.
