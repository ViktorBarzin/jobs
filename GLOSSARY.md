# Job Hunter

Job Hunter helps a person find work. It reads recruiter mail, drafts the replies, collects jobs from job boards, and pools pay data from every user into market figures.

## People and setup

**User**:
A person who has signed in to Job Hunter. The **Admin** is a **User** too.
_Avoid_: account, member, customer

**Admin**:
The one **User** who runs Job Hunter. Only the Admin's LLM calls go through the house model, so the Admin needs no **LLM Key**.
_Avoid_: owner, operator

**Profile**:
A **User**'s level, current pay, target locations, stack and **Floor**. Job Hunter uses it to rank **Roles** and to choose a **Follow-up Reply**.
_Avoid_: preferences, settings

**Floor**:
The lowest total yearly pay a **User** will move for. It stays private: no **Draft** states it or any other number about the **User**.
_Avoid_: minimum, threshold, target comp

**Connected Mailbox**:
A mailbox that a **User** links to Job Hunter. Job Hunter reads recruiter mail from it and sends approved replies from it.
_Avoid_: inbox, account, integration

**LLM Key**:
A **User**'s own key for an LLM provider. A **User** with no LLM Key gets no mail features.
_Avoid_: API key, token, BYO key

## Recruiter mail

**Recruiter Thread**:
A mail thread in a **Connected Mailbox** in which a recruiter offers a role. Job Hunter keeps the full content only of Recruiter Threads.
_Avoid_: lead, opportunity, conversation

**History Scan**:
A one-time read of the mail that is already in a new **Connected Mailbox**, back to a date the **User** chooses. It records **Comp Points** and makes no **Drafts** for threads older than 14 days.
_Avoid_: backfill, import, sync

**Draft**:
A reply to a **Recruiter Thread** that Job Hunter writes and the **User** approves, edits or ignores. Nothing is sent without an **Approval**.
_Avoid_: response, suggestion

**Approval**:
A **User**'s decision to send a **Draft**, as written or edited.
_Avoid_: confirmation, sign-off

**Probe Reply**:
The first **Draft** in a **Recruiter Thread**. It asks for the pay band, level, location, remote policy and team, and says neither yes nor no.
_Avoid_: warm engage, first reply, inquiry

**Follow-up Reply**:
The **Draft** that follows the recruiter's answer to a **Probe Reply**. It declines politely when the band is under the **Floor** and asks for a call when it is above.
_Avoid_: second reply, decline

**Company Research**:
A report on one company's pay bands and red flags, made when a **User** asks for it and run on that **User**'s **LLM Key**.
_Avoid_: deep research, due diligence

**Digest**:
A daily mail to a **User** that lists the **Drafts** waiting for **Approval** and new matching **Roles**. It is not sent on days with nothing in it.
_Avoid_: newsletter, alert, summary

## Jobs and market

**Role**:
One job opening at one company, found by a **Job Source** or named in a **Recruiter Thread**.
_Avoid_: job, posting, listing, vacancy

**Job Source**:
A place Job Hunter collects **Roles** or **Comp Points** from, such as a company's job board or a pay survey. All **Users** share the **Roles** it finds.
_Avoid_: scraper, feed, provider

**Comp Point**:
One observed pay figure for a **Role** at a company, level and location, split into base, bonus and equity. The same band seen by many **Users** is one Comp Point.
_Avoid_: data point, salary, offer, comp

**Market Bucket**:
All **Comp Points** for one company, level and location. It is shown only when it holds 3 or more **Comp Points** from 2 or more **Users**.
_Avoid_: aggregate, cohort, group
