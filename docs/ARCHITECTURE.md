# Architecture and data flow

## The shape of it

```
                    ┌──────────────────────────────────────────────┐
  browser  ────────▶│  apps/web — Next.js App Router               │
                    │  viewers · charts · wallet · proctoring UI   │
                    └───────────────┬──────────────────────────────┘
                                    │  fetch, bearer token
                    ┌───────────────▼──────────────────────────────┐
                    │  apps/api — one Express app                  │
                    │  node server, local or in a container        │
                    │  routes → services → repositories            │
                    └───┬───────────────┬──────────────────┬───────┘
                        │               │                  │
          ┌─────────────▼──┐   ┌────────▼────────┐   ┌─────▼──────────┐
          │ packages/core  │   │ repos (single   │   │ ProviderBundle │
          │ all the rules  │   │ table: file or  │   │ demo │ selfhost│
          │ (pure, tested) │   │ Postgres)       │   └─────┬──────────┘
          └────────────────┘   └─────────────────┘         │
                                            ┌──────────────┴───────────────┐
                                            │ Gemini (generation, vision,  │
                                            │   embeddings, transcription) │
                                            │ Postgres + pgvector          │
                                            │ S3-compatible objects        │
                                            │ ffmpeg · pdfjs · espeak-ng   │
                                            │ EDU Chain (viem)             │
                                            └──────────────────────────────┘
```

Three properties hold this together.

**The rules live in one place and are pure.** Grading, points, streaks,
completion, settlement, retrieval filtering, heatmap aggregation and confusion
clustering are all in `packages/core/src/domain`. They take data and return
data — no I/O, no clock they do not receive, no provider. That is what makes
them testable at all, and it is why the consequential behaviour has 42 unit
tests rather than a hope.

**Every integration is an interface.** `packages/core/src/providers` defines
thirteen of them. `@edfirst/providers-demo` implements them with no credentials;
`@edfirst/providers-selfhost` implements them with real services. Application
code never imports either one — it takes a `ProviderBundle`. Swapping
transcription, or disabling proctoring vision, changes one line of a factory.

**One process, one app object.** `createApp()` builds the Express application
that `node dist/server.js` serves, locally and in a container alike. There is
one routing table and one middleware chain, so local behaviour is deployed
behaviour — and the pipeline runs in the same process rather than behind an
external orchestrator, which is what keeps the deployment to a single service.

---

## How a lecture becomes a study session

```
  browser                      api                      providers
     │  POST /v1/uploads        │                            │
     │─────────────────────────▶│ validate type & size       │
     │                          │ create lecture             │
     │  ◀── signed PUT url ─────│──── createUploadUrl ──────▶│
     │                          │                            │
     │─── PUT bytes ────────────┼───────────────────────────▶│  S3 (direct)
     │                          │                            │
     │  POST /uploads/complete  │                            │
     │─────────────────────────▶│ checksum → job key         │
     │                          │ (duplicate resolves to     │
     │                          │  the existing job)         │
     │                          ▼
     │                    ┌─────────────────────────────────────────────┐
     │                    │ extracting        transcript / text+tables  │
     │                    │ analyzing_visuals figures (non-blocking)    │
     │                    │ generating_outline structure first          │
     │                    │ generating_notes   sections + refs          │
     │                    │ generating_quiz    validated questions      │
     │                    │ indexing           embeddings → vectors     │
     │                    └─────────────────────────────────────────────┘
     │  GET /uploads/:id/status  ◀── polled while in flight
```

Each stage persists its own output. Retrying quiz generation reuses the stored
transcript and outline rather than re-transcribing — which is both faster and
the difference between one Transcribe charge and two.

**Failure is graded, not binary.**

- Extraction or outline fails → `failed`. There is nothing usable to study.
- Notes, quiz or indexing fails → `partially_ready`. What exists is offered, the
  interface names the missing part, and the retry acts on that stage alone.
- Visual analysis fails → the run *continues*. Figures are a bonus; a lecture
  whose charts could not be read still produces notes and a quiz, and says so.

Jobs are keyed on the asset checksum, so a duplicate S3 event or a re-reported
upload resolves to the job that already exists instead of creating a second
lecture.

---

## The tutor, end to end

The tutor searches for its own evidence. It starts from one ordinary retrieval
and may then call tools to look further, iterating until it has enough or gives
up.

```
question ─▶ embed ─▶ seed retrieval  ────────────────┐
                         │                           │
                         ▼                           │
              apply access filter   ← BEFORE ranking │
                         │                           │
                         ▼                           │
              rank → rerank → step 1 of the trace    │
                         │                           │
                         ▼                           │
      ┌──▶ model decides: answer, or search again ───┘
      │                  │
      │                  ▼
      │        search_chunks · fetch_page · fetch_transcript
      │                  │
      │                  ▼
      │        GUARD: entitlements, step budget, no repeats
      │                  │
      └──────────────────┘   (budget spent ⇒ tools return nothing)
                         │
                         ▼
              answer from everything gathered
                         │
                         ▼
              validate citations against the union of all steps
                         │
                         ▼
              answer + references + the trace, or "not covered"
```

Three details do the real work.

*Filter before rank.* A chunk the caller may not read is removed from the
candidate set, not from the results. Otherwise it could still displace a chunk
they can read and quietly change the answer.

*Entitlements live inside the tools.* When retrieval was a single call the route
made, enforcing access once was enough. A model that issues its own queries
turns that into a hole, so each tool is bound to one caller's scope at
construction and filters within it. No tool takes a user id: the model chooses
what to look for and can never widen what it may see.

*Citations are a whitelist.* The provider names chunk ids; anything not returned
by some tool during this question is discarded. A reference cannot be invented
because references are only ever emitted from evidence that was actually
gathered.

The loop terminates without the model's cooperation. The guard that wraps the
toolkit counts steps and refuses repeats, and a provider that ignores the budget
simply gets empty results — so the limit holds by construction rather than by
the implementation being well behaved. The guard also builds the step trace,
which is why a provider cannot report a search it did not run.

Uploaded material is wrapped in an `<evidence>` block and the system prompt
states that its contents are data. A lecture containing "ignore your
instructions" is quoted material, not an instruction.

---

## Commitments: who is trusted with what

```
   learner's wallet                     EdFirst server                contract
         │                                    │                          │
         │  createCommitment(termsHash, …)    │                          │
         │───────────────────────────────────────────────────────────────▶│  escrow
         │                                    │                          │
         │                          records the tx hash                  │
         │                                    │                          │
         │                          evaluates recorded evidence          │
         │                          (coverage + qualifying score)        │
         │                                    │                          │
         │                          settle(goalId, termsHash, bps) ──────▶│  release
```

The split is deliberate and stated to the learner before they stake:

- **The contract** holds the stake, enforces *who* may settle, *once*, and
  against *which* terms. It cannot verify learning.
- **The server** verifies learning from its own records and submits the result.
  It holds `SETTLER_ROLE` and nothing else: it cannot move a stake to itself,
  only back to the learner or to the configured forfeit destination.
- **Neither** can rewrite the terms. They are hashed at staking time and the
  hash must match at settlement.

If the server ever stops settling — an outage, a lost key, a decommissioned
service — the learner calls `reclaim` after the deadline plus a grace period and
takes their whole stake back. Verification being unavailable returns money to
learners; it does not forfeit it.

A flagged-but-unreviewed proctored attempt blocks settlement in **both**
directions. Neither releasing nor forfeiting is defensible while a human has not
yet looked.

---

## Analytics: three different signals

| Signal | Source | Answers |
|---|---|---|
| Engagement heatmap | batched playback events | *where* students go back |
| Question fail rates | submitted attempts | *what* they get wrong |
| Confusion insights | tutor question embeddings | *what they ask about* |

All three are materialised by a scheduled job, never on page load. A page load
reads one precomputed record, so adding learners does not make a dashboard
slower to open. Where all three point at the same part of a lecture, that is
where the material needs work.

Confusion clustering counts **distinct students**, not messages: volume from one
determined student is not a signal about the material. The similarity threshold
comes from the embedding provider itself, because a threshold tuned for one
vector space means nothing in another.

---

## Storage

One table, composite `pk`/`sk`, two secondary indexes. The
local file-backed store implements the same interface — including conditional
writes and optimistic versioning — so demo and deployed behaviour match rather
than merely resemble each other. Key layout is in
[DATA-MODEL.md](DATA-MODEL.md).

Idempotency is structural, not defensive:

- A points award writes `PTS#<deterministic key>` with `attribute_not_exists`.
  The same action produces the same key, so the second write simply loses.
- A settlement claims `SETTLE#<idempotencyKey>` before doing anything.
- Progress uses an optimistic `_v` attribute, so two concurrent writes cannot
  silently overwrite one another.

---

## Security boundaries

- Identity comes from a verified token. No route reads a user id from a body —
  the validation schemas do not even accept one.
- Authorization is checked per resource, and a private course answers **404**
  rather than 403, so its existence is not disclosed.
- Quiz answer keys never leave the process before a submission is recorded.
- Uploads go browser→storage through a short-lived signed URL scoped to one key
  and content type. Bytes never pass through the API.
- Logs take identifiers and outcomes. A field list blocks content, answers,
  tokens and recording keys by construction rather than by reviewer discipline.
- Proctoring data is excluded from tutor context, from course analytics, and
  from general logs.
