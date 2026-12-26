# Implementation Plan: Auto Probe

**Branch**: `002-auto-probe` (work lands on `master` from worktrees) | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md)

## Summary

The Brief and time zone live on `profiles`. The existing extract call also returns Fit when a Brief exists. `thread.process` makes a decline Draft for Not a fit, and for an eligible Probe Reply sets `drafts.auto_send_at` and sends a delayed `draft.auto-probe` job in the same transaction. That job rechecks everything and hands the Draft to the existing `draft.send`. The Setup Interview runs one LLM call per round as a worker job, so the Admin's house-model calls share its queue.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.4, as spec 001.

**Primary Dependencies**: none added. Time-zone maths uses `Intl.DateTimeFormat`.

**Storage**: additive columns and one table ([data-model.md](data-model.md)); two pg-boss queues.

**Testing**: `bun test` with the fixture LLM and fake clock (`src/server/fakes/`); Playwright e2e.

**Performance Goals**: no extra LLM call per thread, so `outcome.probe-within-10min` holds. An interview round takes one call: about 2 minutes on the house model.

**Constraints**: `draft.send` is unchanged. Only `runAutoProbe` and `approveDraftFor` move a Draft to `sending`.

## Constitution Check

*Source: `.specify/memory/constitution.md` 1.0.0.*

| Principle | Result | Evidence |
|---|---|---|
| One default stack, shared plumbing in packages | Pass | No new dependency. |
| Server-only code stays in `*.server.ts` | Pass | New database code in `*.server.ts`. `src/lib/send-window.ts` is pure; the Inbox and the worker both import it. |
| Server functions for the UI, `/api` routes for everyone else | Pass | UI uses server functions; agent access is spec 003. |
| Every change is additive across one deploy | Pass | Nullable or defaulted columns, a new table, new queues. An old image shows a `decline` Draft without its label, which is a safe rollback. |
| Writes notify inside their transaction | Pass | Schedule, cancel, switch-off and interview writes publish to the User's `sub` in their transaction; jobs are sent through `{ tx }`. |
| One codebase for Cloud and the infra path | Pass | Schedules are pg-boss rows with `startAfter`, not timers in memory. |

## Project structure

```text
src/
├── lib/send-window.ts                       # autoProbeSendAt, localDay (pure)
├── lib/query-keys.ts                        # + briefKeys, interviewKeys
├── routes/settings/brief.tsx                # Brief, interview, Auto Probe switch and cap
├── routes/settings/route.tsx                # + "Brief" tab
├── components/brief/{brief-form,interview-cards,auto-probe-panel}.tsx
├── components/inbox/{thread-list,draft-card}.tsx   # Fit chip, "Sends at HH:MM", Cancel
├── components/onboarding/steps.tsx          # offers the interview at the end
├── components/profile/fields.tsx            # time zone
└── server/
    ├── db/schema.server.ts
    ├── profile/brief.{functions,server}.ts
    ├── interview/{interview.functions,interview.server,handlers.server,prompts.server}.ts
    ├── drafts/{process.server,extract,prompts.server,auto-probe.server,handlers.server,send.server}.ts
    ├── inbox/{inbox.server,inbox.functions}.ts
    ├── digest/digest.server.ts
    ├── account/account.server.ts            # deletes setup_interviews
    ├── externals/types.ts                   # Purpose + "interview"
    └── jobs/{queues.server,types}.ts        # draft.auto-probe, interview.round
```

Contracts: [auto-probe.md](contracts/auto-probe.md), [interview.md](contracts/interview.md).

## Build sequence

Each step lands through `homelab work land --verify-cmd "bun run check && bun run build && bun run typecheck && bun run test && bun run test:e2e"`.

| # | Step | Verifiable end state |
|---|---|---|
| 1 | Schema and queues; `bun run db:generate` | one additive migration applies to a fresh and a copied database; all existing tests pass |
| 2 | `send-window.ts` | unit tests pass: Tue 10:12 → 11:12; Fri 18:30 → Mon 08:00; Sat → Mon 08:00; Mon 06:30 → 08:00; 18:00 → 19:00 moves to next day 08:00; both London clock changes; `America/New_York` |
| 3 | Brief, time zone, Auto Probe switch in Settings | e2e: save a Brief, reload, see it; switch disabled without a Brief; clearing the Brief switches it off |
| 4 | Fit in extract; decline Draft | `process.server.test.ts` on 3 fixture mails: Fit stored with reason, Not a fit gets a `decline` Draft in `waiting`; no Brief gives spec 001 behaviour; one live run on the house model over 20 fixture mails in `drafts/__fixtures__/fit/`, each labelled by a plain rule of Viktor's Brief, scores 16 or more (`outcome.fit-agrees`) |
| 5 | Scheduling, `runAutoProbe`, cancel, cap, switch-off | tests: schedule time; Cancel never sends; the 11th waits; a failing check waits; history, migrated and pre-switch mail never scheduled; a new recruiter message nulls the schedule; Follow-up never scheduled; the "two writers of `sending`" test; e2e: "Sends at" and Cancel |
| 6 | Digest list | `digest.server.test.ts`: two Auto Probes listed; a Digest with only Auto Probes is sent |
| 7 | Setup Interview | e2e on the fixture LLM: start, answer 2 rounds, edit the proposal, Save writes Brief and Profile; no LLM Key: not offered; reload mid-round resumes |
| 8 | Comments that state the old rule | `send.server.ts` and `inbox.server.ts` headers name both writers; `grep -rn "only path to .sending." src` is empty |
| 9 | Rollout (below) | live checks pass |

## Rollout

1. Deploy through the normal push to `master`. Check `\d drafts` in `jobs` shows `auto_send_at` and `sent_by`.
2. Save Viktor's Brief in Settings > Brief as Viktor, through `homelab browser as viktor --format playwright`:

   ```text
   Looking for Staff roles. Senior only at £312k total or more.
   Infra, platform and distributed systems; ML infra and AI platforms; trading and low latency; product backend.
   Fit: AI labs and trading firms. Maybe: any other company.
   London or remote UK, any office policy if the pay is right.
   US move only at about £520k total or more; otherwise Maybe.
   Agencies are treated like in-house.
   Count cash and public RSUs; ignore private-company equity.
   Not a fit: crypto or web3, gambling or betting, defence or weapons, contract or day-rate roles.
   ```

3. Switch Auto Probe on for him with cap 10 and time zone Europe/London; screenshot Settings.
4. On the next live recruiter mail, check the Inbox shows its Fit and either "Sends at" or a decline Draft. Check the Digest the next morning.

## Spec 001 changes

`draft.approval-required`, `outcome.zero-unapproved-sends`, the summary line and the Assumptions line now name the Auto Probe exception. data-model.md 001 names the second writer of `sending`.
