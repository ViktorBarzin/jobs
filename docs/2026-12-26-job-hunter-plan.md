---
status: draft
plan: true
---

# Job Hunter: one app for recruiter replies, jobs and market pay

Recruiter mail goes unanswered since recruiter-responder stopped, and job-hunter has no screen. Job Hunter replaces both with one web app at jobs.viktorbarzin.me that anyone can sign up to.

<p class="swatches"><span style="--c:#a5d8ff">users</span> <span style="--c:#d0bfff">admin</span> <span style="--c:#b2f2bb">Job Hunter</span> <span style="--c:#ffd8a8">outside service</span> <span class="deny">removed</span></p>

<details><summary>Summary</summary>
Users connect Gmail or any IMAP mailbox and add their own LLM key. Job Hunter drafts a reply that asks for the pay band, and sends it only after the user approves. Pay from every answer goes into a shared Market screen. All job-hunter job boards move into a shared Jobs screen. Both Python services stop at launch.
</details>

## The whole system

One image runs as a web pod and a worker pod. Only the admin uses the house model.

```excalidraw
[
  {"type": "rectangle", "id": "users", "x": 0, "y": 40, "width": 200, "height": 80, "backgroundColor": "#a5d8ff", "label": {"text": "Users", "fontSize": 18}},
  {"type": "rectangle", "id": "admin", "x": 0, "y": 200, "width": 200, "height": 80, "backgroundColor": "#d0bfff", "label": {"text": "Admin (Viktor)", "fontSize": 18}},
  {"type": "rectangle", "id": "zone", "x": 300, "y": -20, "width": 420, "height": 460, "strokeStyle": "dashed", "strokeColor": "#868e96", "strokeWidth": 1, "backgroundColor": "transparent"},
  {"type": "text", "x": 314, "y": -10, "text": "Homelab cluster", "fontSize": 20, "strokeColor": "#495057"},
  {"type": "rectangle", "id": "web", "x": 360, "y": 40, "width": 300, "height": 80, "backgroundColor": "#b2f2bb", "label": {"text": "Web: Inbox, Jobs,\nMarket, Settings", "fontSize": 16}},
  {"type": "rectangle", "id": "worker", "x": 360, "y": 200, "width": 300, "height": 80, "backgroundColor": "#b2f2bb", "label": {"text": "Worker: poll, sort,\ndraft, send, collect, digest", "fontSize": 16}},
  {"type": "rectangle", "id": "db", "x": 360, "y": 340, "width": 300, "height": 70, "backgroundColor": "#e9ecef", "label": {"text": "Postgres job_hunter_web", "fontSize": 16}},
  {"type": "rectangle", "id": "mail", "x": 820, "y": 0, "width": 240, "height": 70, "backgroundColor": "#ffd8a8", "label": {"text": "Gmail API / IMAP+SMTP", "fontSize": 16}},
  {"type": "rectangle", "id": "llm", "x": 820, "y": 110, "width": 240, "height": 70, "backgroundColor": "#ffd8a8", "label": {"text": "User's LLM key", "fontSize": 16}},
  {"type": "rectangle", "id": "house", "x": 820, "y": 220, "width": 240, "height": 70, "backgroundColor": "#e9ecef", "label": {"text": "claude-agent no-tools", "fontSize": 16}},
  {"type": "rectangle", "id": "boards", "x": 820, "y": 330, "width": 240, "height": 70, "backgroundColor": "#ffd8a8", "label": {"text": "Job boards, HN,\nLinkedIn, pay sources", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "users"}, "end": {"id": "web"}, "strokeColor": "#1971c2", "label": {"text": "approve", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "admin"}, "end": {"id": "web"}, "strokeColor": "#6741d9"},
  {"type": "arrow", "start": {"id": "worker"}, "end": {"id": "mail"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "worker"}, "end": {"id": "llm"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "worker"}, "end": {"id": "house"}, "strokeColor": "#6741d9", "label": {"text": "admin only", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "worker"}, "end": {"id": "boards"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "worker"}, "end": {"id": "db"}, "strokeColor": "#495057"}
]
```

## A recruiter mail

Nothing leaves without an approval. Every answer with numbers adds a Comp Point.

```excalidraw
[
  {"type": "rectangle", "id": "s1", "x": 0, "y": 0, "width": 220, "height": 90, "backgroundColor": "#ffd8a8", "label": {"text": "1. Recruiter mails", "fontSize": 16}},
  {"type": "rectangle", "id": "s2", "x": 280, "y": 0, "width": 220, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "2. Sort, extract,\ndraft Probe Reply", "fontSize": 16}},
  {"type": "rectangle", "id": "s3", "x": 560, "y": 0, "width": 220, "height": 90, "backgroundColor": "#a5d8ff", "label": {"text": "3. User sends,\nedits or ignores", "fontSize": 16}},
  {"type": "rectangle", "id": "s4", "x": 840, "y": 0, "width": 220, "height": 90, "backgroundColor": "#ffd8a8", "label": {"text": "4. Recruiter\nanswers with band", "fontSize": 16}},
  {"type": "rectangle", "id": "s5", "x": 840, "y": 170, "width": 220, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "5. Comp Point\ninto Market", "fontSize": 16}},
  {"type": "rectangle", "id": "s6", "x": 560, "y": 170, "width": 220, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "6. Follow-up Reply:\ndecline or call", "fontSize": 16}},
  {"type": "rectangle", "id": "s7", "x": 280, "y": 170, "width": 220, "height": 90, "backgroundColor": "#a5d8ff", "label": {"text": "7. User approves", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "s1"}, "end": {"id": "s2"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "s2"}, "end": {"id": "s3"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "s3"}, "end": {"id": "s4"}, "strokeColor": "#1971c2"},
  {"type": "arrow", "start": {"id": "s4"}, "end": {"id": "s5"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "s5"}, "end": {"id": "s6"}, "strokeColor": "#495057", "label": {"text": "by Floor", "fontSize": 14}},
  {"type": "arrow", "start": {"id": "s6"}, "end": {"id": "s7"}, "strokeColor": "#495057"}
]
```

| Rule | Value |
|---|---|
| Market Bucket shows | 3+ Comp Points; recruiter-mail points from 2+ Users |
| Draft states the user's pay or Floor | never |
| History Scan | 1, 3, 6 or 12 months (default 3) or skip; Drafts only for the last 14 days |
| No LLM key | Jobs and Market only |
| Gmail connect | unverified Google app, 100-user cap; IMAP always offered |
| Account deletion | all personal data goes; anonymised Comp Points stay |

## Build and cut-over

Each step lands on master and ends in a state that can be checked. Both pods stay at 0 replicas until step 15.

```excalidraw
[
  {"type": "rectangle", "id": "a", "x": 0, "y": 0, "width": 230, "height": 90, "backgroundColor": "#e9ecef", "label": {"text": "1-2 Infra skeleton,\nschema, crypto", "fontSize": 16}},
  {"type": "rectangle", "id": "b", "x": 270, "y": 0, "width": 230, "height": 90, "backgroundColor": "#d3f9d8", "label": {"text": "3-4 Job Sources,\nJobs screen", "fontSize": 16}},
  {"type": "rectangle", "id": "c", "x": 540, "y": 0, "width": 230, "height": 90, "backgroundColor": "#d3f9d8", "label": {"text": "5-9 Keys, IMAP, send,\nGmail, History Scan", "fontSize": 16}},
  {"type": "rectangle", "id": "d", "x": 810, "y": 0, "width": 230, "height": 90, "backgroundColor": "#d3f9d8", "label": {"text": "10-14 Market, research,\nDigest, delete, import", "fontSize": 16}},
  {"type": "rectangle", "id": "e", "x": 810, "y": 160, "width": 230, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "15 Go live,\nopen sign-up", "fontSize": 16}},
  {"type": "rectangle", "id": "f", "x": 540, "y": 160, "width": 230, "height": 90, "backgroundColor": "#b2f2bb", "label": {"text": "16-17 Import legacy data,\nstop both Python services", "fontSize": 16}},
  {"type": "rectangle", "id": "old", "x": 270, "y": 160, "width": 230, "height": 90, "backgroundColor": "#e9ecef", "strokeColor": "#e03131", "strokeStyle": "dashed", "label": {"text": "job-hunter,\nrecruiter-responder", "fontSize": 16}},
  {"type": "arrow", "start": {"id": "a"}, "end": {"id": "b"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "b"}, "end": {"id": "c"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "c"}, "end": {"id": "d"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "d"}, "end": {"id": "e"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "e"}, "end": {"id": "f"}, "strokeColor": "#495057"},
  {"type": "arrow", "start": {"id": "f"}, "end": {"id": "old"}, "strokeColor": "#e03131", "strokeStyle": "dashed", "endArrowhead": "bar", "label": {"text": "switched off", "fontSize": 14}}
]
```

| You do by hand | When |
|---|---|
| Create the Google OAuth client in Google Cloud Console | before step 8 |
| Sign in once as Admin | step 15 |
| Connect me@ and spam@ with History Scan skipped | step 16 |

Spec, plan and research: `viktor/job-hunter-web`, `specs/001-job-hunter/`.
