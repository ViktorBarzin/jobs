# Feature Specification: Auto Probe

**Feature Branch**: `002-auto-probe`

**Created**: 2026-12-26

**Status**: Draft

**Input**: Viktor's decisions of 2026-12-26. Terms: `GLOSSARY.md`.

Jobs sorts new Recruiter Threads by the User's Brief and, if switched on, sends Fit and Maybe Probe Replies after a cancellable delay.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Write a Brief (Priority: P1)

**Why this priority**: Fit and Auto Probe read it.

**Independent Test**: Save a Brief, reload Settings, edit it.

**Acceptance Scenarios**:

1. **When** a User saves a Brief, **Then** Settings shows it, editable.
2. **Given** no Brief, **Then** Auto Probe cannot be switched on.

---

### User Story 2 - See Fit in the Inbox (Priority: P1)

**Why this priority**: The User sees at once which threads matter.

**Independent Test**: Deliver one fixture mail per Fit; check labels and Drafts.

**Acceptance Scenarios**:

1. **Given** a Brief, **When** a recruiter mail starts a thread, **Then** the Inbox shows Fit, Maybe or Not a fit with a one-line reason.
2. **Given** Not a fit, **Then** the Draft is a decline waiting for Approval; Fit and Maybe get a Probe Reply.

---

### User Story 3 - Auto Probe (Priority: P1)

**Why this priority**: Most Probe Replies go out unchanged; this removes that tap.

**Independent Test**: On a fake clock, deliver a Fit mail, check "Sends at", advance, check the send; repeat with Cancel.

**Acceptance Scenarios**:

1. **Given** Auto Probe on, **When** a Fit thread is sorted Tuesday 10:12, **Then** the Inbox shows "Sends at 11:12" with Cancel, and it sends then.
2. **When** sorted Friday 18:30, **Then** it sends Monday 08:00.
3. **When** the User presses Cancel, **Then** it becomes a waiting Draft.
4. **Given** 10 Auto Probes that day, **Then** the 11th waits for Approval.
5. **Given** a sent Auto Probe, **When** the recruiter answers, **Then** the Follow-up Reply waits for Approval.

---

### User Story 4 - Setup Interview (Priority: P2)

**Why this priority**: A blank Brief is hard to write.

**Independent Test**: With a fixture LLM, answer two rounds, edit the proposal, Save.

**Acceptance Scenarios**:

1. **When** the User starts it, **Then** a round of question cards shows, each with a question, 2 to 4 options (one marked Recommended) and a free-text answer.
2. **When** the interview ends, **Then** it shows a proposed Brief and Profile changes; nothing is saved until Save.

---

### User Story 5 - Auto Probes in the Digest (Priority: P3)

**Why this priority**: The User sees what went out in their name.

**Independent Test**: Send two Auto Probes, run the Digest, read it.

**Acceptance Scenarios**:

1. **When** the Digest runs, **Then** it lists the Auto Probes sent since the last Digest.

---

### Edge Cases

- The recruiter writes again before the send: the Auto Probe becomes a waiting Draft.
- The LLM call fails: no Fit, and the Probe Reply waits for Approval.
- A clock change: the window follows local time.
- A mail that argues for its own Fit can at most get a Probe Reply, whose text comes from the User's template, not the model.

## Requirements *(mandatory)*

### Functional Requirements

**Brief**

- **brief.edit**: Users MUST be able to write and edit a Brief of up to 2,000 characters in Settings.
- **brief.fit-input**: Fit MUST be judged from the Brief and the Profile.

**Setup Interview**

- **interview.entry**: It MUST start from Settings; onboarding MUST offer it at its end.
- **interview.needs-llm**: It MUST run on the User's LLM Key, or the house model for the Admin; without either it is not offered.
- **interview.cards**: Each round MUST show question cards: a question, 2 to 4 options with exactly one marked Recommended, and a free-text answer.
- **interview.rounds**: Each round MUST follow from all earlier answers; round 5 at the latest MUST end with a proposal.
- **interview.proposal**: The proposal MUST show a Brief and Profile changes (level, Floor, target locations, stack), both editable.
- **interview.topics-card**: One round MUST ask which Probe Topics to tick, and the proposal MUST show them, editable.
- **interview.save**: Only Save MUST write them.
- **interview.resume**: A User MUST have at most one open interview; returning resumes it.

**Fit**

- **fit.label**: With a Brief, each new Recruiter Thread MUST get Fit, Maybe or Not a fit and a one-line reason, shown in the Inbox list and thread.
- **fit.no-brief**: Without a Brief, a thread MUST get no Fit; Drafts follow spec 001.
- **fit.decline-draft**: A Not a fit thread MUST get a polite decline Draft instead of a Probe Reply.
- **fit.set-once**: Fit MUST be set when the thread is first sorted and not change.

**Auto Probe**

- **autoprobe.default-off**: Auto Probe MUST be off for every User and MAY be on only while a Brief exists; clearing the Brief switches it off.
- **autoprobe.probe-only**: Only a Probe Reply MAY send without Approval; Follow-up Replies and declines MUST wait for it.
- **autoprobe.model-text**: The Auto Probe switch MUST say that it sends model-written Probe Replies. A Probe that fell back to the filled template MUST wait for Approval. The release that makes Probe Replies model-written MUST switch Auto Probe off for every User.
- **autoprobe.eligible**: A Probe Reply MUST be scheduled only when the thread is Fit or Maybe, it is the model's text and passes all three Draft checks and the Probe refusals (spec 001, `draft.probe-refusals`), and its recruiter message came as live mail after Auto Probe was switched on and at most 14 days ago. History Scan and migrated threads never qualify.
- **autoprobe.send-window**: It MUST send 1 hour after sorting, Monday to Friday 08:00 to 19:00 in the User's time zone; a time outside moves to the start of the next window.
- **autoprobe.time-zone**: The Profile MUST hold a time zone, default Europe/London.
- **autoprobe.cancel**: The Inbox MUST show "Sends at HH:MM" with Cancel, which turns it into a waiting Draft. Send, edit and ignore work as for any Draft.
- **autoprobe.daily-cap**: At most 10 Auto Probes MUST send per User per local day, a cap the User can change in Settings; beyond it, Probe Replies wait for Approval.
- **autoprobe.recheck**: At send time Jobs MUST check again that Auto Probe is on, the checks pass, the cap holds and the recruiter has not written again; else the Draft waits.
- **autoprobe.switch-off**: Switching off MUST turn every scheduled Auto Probe into a waiting Draft.
- **autoprobe.send-path**: An Auto Probe MUST send like an approved Draft (`draft.send-in-thread`).

**Digest**

- **digest.lists-auto-probes**: The Digest MUST list Auto Probes sent since the last Digest, with company, role and time; this list alone makes a Digest non-empty.

**Spec 001 change**

- `draft.approval-required` now allows the Auto Probe exception and points here.

### Key Entities

Brief, Setup Interview, Fit and Auto Probe: `GLOSSARY.md`; fields: [data-model.md](data-model.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **outcome.auto-probe-in-window**: Every Auto Probe leaves at least 1 hour after sorting, inside Monday to Friday 08:00 to 19:00 User time.
- **outcome.no-other-auto-send**: Zero Follow-up Replies or declines leave without an Approval.
- **outcome.cap-held**: No User gets more Auto Probes in a local day than their cap.
- **outcome.cancel-holds**: Zero cancelled Auto Probes are sent.
- **outcome.fit-agrees**: On 20 labelled recruiter mails and Viktor's Brief, Fit matches the label on 16 or more.

## Assumptions

- Fit comes from the call that already extracts a thread's fields: no extra LLM call.
- Changing a Fit by hand and re-sorting old threads are out of scope.
- The decline uses the Follow-up decline wording.
- Viktor's Brief is saved at launch with Auto Probe on (plan, Rollout).
