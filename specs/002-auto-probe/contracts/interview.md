# Contract: Setup Interview

## Server functions (`src/server/interview/interview.functions.ts`)

| Function | Input | Returns | IDs |
|---|---|---|---|
| `getInterview` | none | `Interview \| null`: `{ id, state, round, questions, proposal, error }` of the open one | interview.resume |
| `startInterview` | none | `{ id }`; reuses the open one; else inserts `thinking` and sends `interview.round`. `{ ok: false, reason: "no_llm" }` without a back end | interview.entry, interview.needs-llm |
| `answerRound` | `{ id, answers: Answer[] }`, one per question | `{ ok: true }`; state `asking` to `thinking`, sends `interview.round` | interview.rounds |
| `retryRound` | `{ id }` | `{ ok: true }`; `failed` to `thinking` | |
| `saveInterview` | `{ id, brief: string (1..2000), profile: ProfileChanges }` | `{ ok: true }`; writes `profiles.brief` and the given fields, state `saved` | interview.save |
| `abandonInterview` | `{ id }` | `{ ok: true }` | |

Query key `interviewKeys.all = ["interview"]`; every write publishes it to the User.

```ts
const Question = z.object({
  id: z.string().max(40),
  text: z.string().max(200),
  options: z.array(z.object({ label: z.string().max(80), recommended: z.boolean() }))
    .min(2).max(4)
    .refine((o) => o.filter((x) => x.recommended).length === 1),
});
const Answer = z.object({
  questionId: z.string().max(40),
  choice: z.number().int().min(0).max(3).nullable(),
  text: z.string().max(500).nullable(),
}).refine((a) => a.choice !== null || a.text);
const ProfileChanges = z.object({
  level: LevelSlug.optional(),
  floorGbp: z.number().min(0).max(10_000_000).optional(),
  targetLocations: z.array(z.string()).max(10).optional(),
  stack: z.array(z.string()).max(30).optional(),
});
```

## Queue

| Queue | Policy, key | Payload | What it does |
|---|---|---|---|
| `interview.round` | `exclusive`, `interviewId`, `retryLimit: 0` | `{ interviewId }` | Only in state `thinking`. One `json()` call, purpose `interview`, on `llmFor(sub)`, so the Admin's call goes through the house model queue. On success, writes the next round (`asking`) or the proposal (`proposed`). On an LLM error, writes `failed` and `error`. |

## LLM (`src/server/interview/prompts.server.ts`)

Input: current Brief, Profile (level, locations, stack; Floor only if set), and every earlier round with its answers. Round 5 adds "you must propose now".

```ts
z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("questions"), questions: z.array(Question).min(1).max(5) }),
  z.object({ kind: z.literal("proposal"), brief: z.string().max(2000), profile: ProfileChanges }),
])
```

The system prompt asks short, concrete questions about roles, level, companies, deal breakers, location, pay bars, and what counts as Fit, Maybe and Not a fit. It writes the Brief as about 10 plain lines in the User's voice. Temperature 0.4.

`Purpose` in `src/server/externals/types.ts` gains `interview`.
