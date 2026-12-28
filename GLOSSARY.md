# Jobs

Jobs helps a person find work. It reads recruiter mail, drafts the replies, collects **Roles** from job boards, and pools pay data from every user into market figures.

## People and setup

**User**:
A person who has signed in to Jobs. The **Admin** is a **User** too.
_Avoid_: account, member, customer

**Admin**:
The one **User** who runs Jobs. Only the Admin's LLM calls go through the house model, so the Admin needs no **LLM Key**.
_Avoid_: owner, operator

**Profile**:
A **User**'s level, current pay, target locations, stack and **Floor**. Jobs uses it to rank **Roles** and to choose a **Follow-up Reply**.
_Avoid_: preferences, settings

**Place**:
A city, a country, or remote work from a country or region. A **User** targets Places, and each **Role** is matched to the Places its location names.
_Avoid_: location bucket, region, area

**Floor**:
The lowest total yearly pay a **User** will move for. It stays private: no **Draft** states it or any other number about the **User**.
_Avoid_: minimum, threshold, target comp

**Connected Mailbox**:
A mailbox that a **User** links to Jobs. Jobs reads recruiter mail from it and sends approved replies from it.
_Avoid_: inbox, account, integration

**LLM Key**:
A **User**'s own key for an LLM provider. A **User** with no LLM Key gets no mail features.
_Avoid_: API key, token, BYO key

**Brief**:
A **User**'s own short description of the work they want: roles, companies, deal breakers and pay bars. Jobs judges each **Recruiter Thread** against it.
_Avoid_: preferences, criteria, prompt

**Setup Interview**:
Rounds of question cards that ask a **User** what they want and end with a **Brief** and **Profile** changes to save.
_Avoid_: onboarding chat, questionnaire, wizard

**API Key**:
A **User**'s key for their own agents, either Full or Read only. It is not an **LLM Key**.
_Avoid_: token, PAT, access key

## Recruiter mail

**Recruiter Thread**:
A mail thread in a **Connected Mailbox** in which a recruiter offers a role. Jobs keeps the full content only of Recruiter Threads.
_Avoid_: lead, opportunity, conversation

**History Scan**:
A one-time read of the mail that is already in a new **Connected Mailbox**, back to a date the **User** chooses. It records **Comp Points** and makes no **Drafts** for threads older than 14 days.
_Avoid_: backfill, import, sync

**Draft**:
A reply to a **Recruiter Thread** that Jobs writes and the **User** approves, edits or ignores. Nothing is sent without an **Approval**, except an **Auto Probe**.
_Avoid_: response, suggestion

**Approval**:
A **User**'s decision to send a **Draft**, as written or edited.
_Avoid_: confirmation, sign-off

**Probe Reply**:
The first **Draft** in a **Recruiter Thread**, written by the model from the recruiter's mail. It asks about the **Probe Topics** the mail leaves open and says neither yes nor no.
_Avoid_: warm engage, first reply, inquiry

**Probe Topic**:
One thing a **User** wants every **Probe Reply** to ask the recruiter about, such as the pay band or the AI tooling budget. The pay band is always one.
_Avoid_: interest, question, perk

**Fit**:
How well a **Recruiter Thread** matches its **User**'s **Brief**: Fit, Maybe or Not a fit.
_Avoid_: score, match, relevance

**Auto Probe**:
A **Probe Reply** that Jobs sends without an **Approval**, for a thread whose **Fit** is Fit or Maybe, after a delay the **User** can cancel.
_Avoid_: auto reply, autoresponder

**Follow-up Reply**:
The **Draft** that follows the recruiter's answer to a **Probe Reply**. It asks for any missing pay, asks once for room when the band is under the **Floor**, declines politely when it stays under, and asks for a call when it is at or above.
_Avoid_: second reply, decline

**Company Research**:
A report on one company's pay bands and red flags, made when a **User** asks for it and run on that **User**'s **LLM Key**.
_Avoid_: deep research, due diligence

**Digest**:
A daily mail to a **User** that lists the **Drafts** waiting for **Approval** and new matching **Roles**. It is not sent on days with nothing in it.
_Avoid_: newsletter, alert, summary

## Roles and market

**Role**:
One job opening at one company, found by a **Job Source** or named in a **Recruiter Thread**.
_Avoid_: job, posting, listing, vacancy

**Job Source**:
A place Jobs collects **Roles** or **Comp Points** from, such as a company's job board or a pay survey. All **Users** share the **Roles** it finds.
_Avoid_: scraper, feed, provider

**Comp Point**:
One observed pay figure for a **Role** at a company, level and location, split into base, bonus and equity. The same band seen by many **Users** is one Comp Point.
_Avoid_: data point, salary, offer, comp

**Market Bucket**:
All **Comp Points** for one company, level and location. It is shown only when it holds 3 or more **Comp Points**, and its **Comp Points** from recruiter mail come from 2 or more **Users**.
_Avoid_: aggregate, cohort, group
