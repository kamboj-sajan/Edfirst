# Status: what works, what does not

An honest inventory. "Works" here means *verified running*, not *written*. Where
something is partial or missing, it says so and says why.

Verification standing at the time of writing:

```
packages/core       49/49 unit tests pass
apps/api            23/23 integration tests pass (real HTTP, real store)
apps/api            20/20 again with EDFIRST_STORE=postgres, real database
                    (before the agentic tutor; not re-run since)
apps/api            13/13 Postgres store contract tests, real database
contracts           29/29 Hardhat tests pass
all five packages   typecheck clean
apps/web            builds, 30 routes (29 + the favicon)
browser pass        13/15 checks at the last run — see the notes below
```

---

## The AWS stack was removed

The project previously carried a second connected-mode bundle backed by Amazon
services, selected with `EDFIRST_PROVIDERS=aws`. It has been deleted, along with
the DynamoDB store, the Lambda entry points and the SAM/Step Functions
templates. There is one connected bundle now, and `EDFIRST_PROVIDERS` no longer
exists.

The reason is that it was the part of the project least likely to ever be
proven: it needed eight credentials and a billed account to run at all, so it
stayed permanently in the "implemented but not verified" column while the
self-hosted bundle was being verified against a real database and a real object
store. Carrying two connected stacks meant every change had to be made twice,
and one of the two could not be tested.

Two files moved rather than being deleted, because neither was actually an AWS
commitment. `s3.ts` speaks the S3 *protocol*, which is how the project reaches
Cloudflare R2, MinIO and Backblaze B2; `chain.ts` is viem talking to an EDU
Chain RPC endpoint. Both now live in `packages/providers-selfhost`.

Amazon Cognito went with it. Authentication in connected mode is any OpenID
Connect issuer — Clerk, Google, Auth0 — which was already the default.

What this costs: there is no longer a managed-service deployment path in the
repository, and `docs/CONNECTED-SETUP.md` and `docs/DEPLOYMENT.md` are gone.
[DEPLOY-VERCEL-RENDER.md](DEPLOY-VERCEL-RENDER.md) is the deployment document.

---

## Complete and verified

### The learning journey

| | Status | Verified by |
|---|---|---|
| Sign up, sign in, roles, sessions | Working | Integration tests, browser pass |
| Upload PDF / video / pasted text | Working | Seed runs the real pipeline |
| Eleven-stage processing pipeline | Working | Seed; admin job screen |
| Stage-level retry without redoing earlier stages | Working | Retry endpoint reads stored outputs |
| Outline derived from the material's own structure | Working | Seed output |
| Notes with source references that navigate | Working | Browser: "Page 1" chips resolve |
| Versioned content, old versions resolvable | Working | Data model; attempt references |
| Quiz generation with validation | Working | Unit tests reject malformed sets |
| Server-side grading; no key to the client | Working | `redactQuiz` + a test that fails if a key leaks |
| Rubric short answers with a review path | Working | Unit tests, instructor review endpoint |
| Tutor answers only from retrieved evidence | Working | Browser pass |
| Tutor declines out-of-scope questions | Working | Integration test + browser pass: mercury question declined |
| Agentic tutor: the model searches for its own evidence | Working | Integration tests; demo loop is deterministic |
| Tool calls cannot widen the caller's entitlements | Working | A test where the forbidden chunk is the *best* match for the query and is still never returned |
| The search budget terminates without the model's cooperation | Working | 7 unit tests on the pure policy; the guard refuses past the budget |
| The step trace is recorded by the guard, not the model | Working | Provider return type carries no trace |
| Citations validated against retrieved chunks | Working | Whitelist in `retrieval.ts` |
| Access filter applied before ranking | Working | Unit tests |
| Progress, completion by evidence not by opening | Working | Unit tests, seed |
| Points, streaks, achievements, leaderboards | Working | Seed produces a real 5-day streak |
| Engagement heatmap, question fail rates | Working | Computed from seeded activity |
| Confusion clustering by distinct students | Working | Seed produces real clusters |
| Instructor approval before publishing a clarification | Working | Endpoint + UI |
| Peer explanations with eligibility and moderation | Working | Integration tests |
| Proctoring: consent, recording, signals, review | Working | Integration tests |
| Retention deletion of recordings | Working | Test deletes media, keeps consent |
| English + Hindi, glossary, version-keyed cache | Working | Content endpoints |
| Narration cached by note version/voice/language | Working | Demo provider (espeak-ng) |

### Commitments and the contract

| | Status |
|---|---|
| `LearningCommitment.sol`, 29 tests | Complete |
| Terms hashed identically by server and contract | Verified — shared canonical JSON |
| Authorized settlement, duplicate protection | Tested |
| Reclaim path if verification is unavailable | Tested, works while paused |
| Reward pool capped at balance | Tested |
| Flagged-unreviewed attempt blocks settlement both ways | Tested |
| Idempotent settlement via conditional write | Tested |
| Wallet linking by signature recovery | Working |
| Deployment and pool-funding scripts | Written, **not run against a live testnet** |

### Infrastructure and docs

| | Status |
|---|---|
| GitHub Actions CI: typecheck, both test suites, web build, a real seed run, and the 29 contract tests | Written, **not yet run** — the repository has no remote |
| Dockerfile + `docker-compose.yml` for a local Postgres | Working |
| `render.yaml` for the API container | Written, **not deployed** |
| `.env.example`, no secrets, verified chain values | Complete |
| Architecture, data model, API, self-hosted setup, deployment, privacy | Complete |

---

## Known gaps

**These are the honest ones. None is hidden behind a stub that pretends to work.**

### Browser-pass failures (fixed in code; not yet re-run)

1. ~~**A text lecture's source panel shows "The source text could not be
   loaded."**~~ **Fixed, and it was two faults, not one.** The product bug was
   the data directory resolving against the working directory, so `npm run seed`
   (which npm runs from `apps/api/`) and a server started from the repository
   root used different ones; it is now anchored to the repository root by
   `repositoryRoot()` in `apps/api/src/config.ts`, and an explicit
   `EDFIRST_DATA_DIR` still wins and still resolves from the cwd. Verified by
   seeding into a scratch directory and fetching the text lecture's source
   through its signed URL. The check itself was also wrong: it accepted only a
   canvas or a video, and a text lecture renders neither, so it would have
   stayed red on the fixed product. It is now source-type aware.

2. ~~**The browser check for a note's source reference used a case-sensitive
   pattern**~~ **Fixed.** The chip renders "Page 1" (`SourceRefButton` in
   `workspace.tsx`), and the pattern in `scripts/e2e.mjs` now has the `i` flag.
   This was a test bug, not a product bug. The corrected check has **not been
   re-run**, because Playwright is not installed here.

### The self-hosted stack (Postgres + pgvector + Gemini)

This is now the only connected-mode bundle: `EDFIRST_MODE=connected` selects
it, with no second variable to set. Setup is in
[SELFHOST-SETUP.md](SELFHOST-SETUP.md).

**Verified running**, against a real PostgreSQL 16 with pgvector:

| | Evidence |
|---|---|
| `PostgresDocumentStore` implements the store contract | 13/13 contract tests, including conditional writes, the version-guarded update under five concurrent writers, cursor pagination and TTL |
| Byte-order sort keys match the file store | A test that fails under Postgres' default collation; the columns are `COLLATE "C"` |
| The whole HTTP surface works on Postgres | The API integration tests re-run with `EDFIRST_STORE=postgres` — 20/20 at the time; the three agentic-tutor tests added since have not been re-run against Postgres |
| The real pipeline writes to Postgres | `npm run seed` against Postgres: 3 lectures, 19 chunks, points, streaks, leaderboards |
| pgvector retrieval ranks and filters correctly | A check where the *closest* vector is outside the caller's entitlements and is correctly never returned |
| Idempotent chunk upsert, delete by lecture | Same check |
| S3-compatible object storage (R2, MinIO, B2) | Verified against a real MinIO: put/get/head/list/delete, and **both** presigned directions — a browser `PUT` to the upload URL and a `GET` from the download URL |
| `.env` is actually loaded | Was not, until fixed: the API starts reporting `mode=connected, store=postgres, auth=oidc` |
| A blank staking address hides staking instead of killing startup | Was not, until fixed — the bundle threw while being constructed |

**Also verified**, once a real Gemini key, Clerk issuer and Neon database were
configured:

| | Evidence |
|---|---|
| Neon Postgres | Connected to PostgreSQL 18.6; repository-layer round trip |
| Clerk OIDC discovery | `/.well-known/openid-configuration` returned 200, JWKS reachable with one signing key |
| Gemini embeddings | 3 distinct 768-dimension vectors in one batched call |
| Gemini generation | Tutor answered from evidence and cited the supplied chunk |
| **The tutor declines out-of-scope questions** | Asked for the atomic mass of mercury against statistics evidence: refused, `insufficientEvidence` true |
| Gemini translation | English to Hindi, Markdown preserved |
| Retrieval end to end | Embed → pgvector upsert → query with real vectors, top score 0.836, and a caller without entitlement retrieves nothing |
| The model fallback chain | Observed live: translation fell through to `gemini-3.5-flash-lite` and reported that model in its origin |

**Clerk sign-in is now wired end to end in code**, and was missing before:
the API verified issuer tokens while the web client still rendered its own
email/password form and posted to the local sign-in route, which does not
exist in OIDC mode. The client now mounts Clerk's own widgets when the server
reports `provider: 'oidc'`, sends a freshly minted session token as a bearer
token on every call, and the API provisions the profile on first sight of a
user — without which an issuer account authenticated successfully and then had
no role, no timezone and no streak.

**Proctoring in the self-hosted bundle:** recording, consent, client-side
signals, flagging, review and retention deletion all work. Server-side face
detection does not exist here, and `EDFIRST_PROCTORING_VISION=true` is now a
startup error rather than a silent no-op — the stand-in detector returns no
signals for every frame, so enabling it would have run exams under the belief
that faces were monitored while nothing was watching. Routing webcam frames to
the Gemini free tier was rejected as the alternative, because that tier's terms
allow human review of submitted content.

**Still not run:**

- **Gemini speech recognition.** No video with an absent caption track was
  processed, so the `gemini-3.5-transcribe` path and the Files API upload are
  unexercised.
- **Clerk token verification.** Discovery and JWKS fetch work; no real
  end-user token has been verified, because that needs a browser sign-in.
- **A full lecture through the pipeline in connected mode**, and therefore
  Gemini vision on a real figure.

### Not run against real services

Most of connected mode is verified above, against a real PostgreSQL and a real
MinIO. What remains is **not verified end to end**: the code paths exist, the
configuration is documented, and the failure behaviour is deliberate (a missing
value is a startup error; a failed call is a 503). But "implemented" is not
"proven", and this section is where that distinction belongs. Specifically
unverified:

- An end-user OIDC token verified against a real issuer, which needs a browser
  sign-in
- Gemini transcription on real lecture audio, and Gemini vision on a real figure
- A full lecture through the pipeline in connected mode
- The API container deploying cleanly from `render.yaml`
- The contract deployed to EDU Chain testnet, and a real staking round-trip

### Demo mode limits, by design

- **No speech recognition.** Demo mode transcribes from a sidecar `.vtt`/`.srt`
  or embedded subtitles. With neither, it reports the gap rather than inventing
  a transcript. This is the intended behaviour, not a missing feature.
- **The chain is simulated.** Simulated transactions carry a **Simulated**
  badge and are never given an explorer link.
- **Generation is extractive and deterministic**, not a language model. It
  computes quiz answers from real tables and charts, which makes them checkable
  against the source — but the prose is assembled from the material rather than
  written.

### Smaller, known

- ~~**Markdown heading markers leak into some note bodies**~~ **Fixed, at the
  sentence splitter.** A heading line carries no terminating punctuation, so
  `splitSentences` glued it onto the sentence after it and the pair surfaced
  verbatim in a note's overview and takeaways and could do the same in an
  extractive tutor answer. `splitSentences` in `textkit.ts` now drops heading
  lines, which fixes every sentence-level reader at once; `contentWords` still
  reads the original text, so key terms are unchanged. Separately,
  `detectHeadings` now recognises `## Heading`, which is what gives the seeded
  text lecture real section titles — it reaches that path because
  `generateNotes` treats any extraction carrying a page count as a PDF.
  Verified on a fresh seed: no `##` in any notes row, and tutor answers over
  heading-led chunks come back clean.
- ~~**`npm run seed` did not build first**~~ **Fixed.** `dist/` is gitignored, but
  the root `seed` script ran `node dist/seed.js` directly, so the documented
  `npm install && npm run seed` failed on a fresh clone and silently ran stale
  code on an old one. `dev` and `test` already built first; `seed` now does too.
  Verified by deleting `apps/api/dist/seed.js` and re-running it.
- **Playwright is not a dependency, on purpose.** It is only needed for the
  browser pass and downloads a browser, so it stays out of the default install.
  `npm run test:e2e` says how to install it; it was installed here with
  `--no-save`.
- ~~**No favicon**~~ **Added** as `apps/web/src/app/icon.svg`. Verified: the
  built app serves it (200, `image/svg+xml`) and pages link to it.
- ~~**A course PATCH silently reset fields it was not given.**~~ **Fixed.**
  `updateCourseSchema` was `createCourseSchema.partial()`, and `.partial()`
  makes a key optional without removing its `.default()`, so an absent key still
  parsed to its default. The route spreads the parsed body over the stored
  course, so a PATCH setting only the proctoring policy also flipped
  `visibility` to `private` — revoking access for every enrolled student, who
  then got a 404 by design — and emptied the description and tags. The update
  schema is now declared explicitly with `.optional()` and no defaults. Found by
  changing a course's proctoring policy and watching the student lose the
  course.
- **The e2e journey does not yet submit a quiz or complete a stake**; it opens
  both screens and asserts the key is absent, but the full round-trip is
  covered by integration tests rather than in the browser.
- ~~**`DEMO-WALKTHROUGH.md` is not written.**~~ **Written.** Steps 1, 2, 4 and
  5 were checked against a running API on Node 20.17 (tutor decline and
  citations, no answer key in the quiz and attempt responses). The PDF
  page-chip step and the instructor screens were **not exercised here**.
- **PDF lectures need Node 22.13+, and video frames need `ffmpeg`.** `pdfjs-dist`
  declares `engines: >=22.13.0` and calls `Promise.withResolvers`, which Node 20
  does not have, so on Node 20 a PDF lecture fails at *Extracting text* with
  `Promise.withResolvers is not a function`. The root `engines` field said
  `>=20.11`, which promised a Node the dependency tree cannot run; it now says
  `>=22.13.0`, matching `.nvmrc`. Without `ffmpeg` on the PATH a video lecture
  stays *partially ready* and says why. Both are reported honestly in the
  processing panel rather than being swallowed.
- **Points recompute reads a time range of events.** Fine at these sizes, would
  want a rolling aggregate at a hundred thousand learners. Noted in the data
  model.
- **One genuine table scan**, bounded and administrator-only, for the admin
  listings.

---

## What is deliberately not built

- **No email delivery.** There is no SMTP path and no mail provider wired in.
  In-app notifications are complete and are the delivery mechanism.
- **No payment or token issuance.** Points are gamification and never
  transferable. Keeping those separate was a requirement and is enforced by
  there being no shared code path.
- **No mobile apps.** The web client is responsive.
- **No LMS import.** Upload and paste only.

---

## How to check any of this yourself

```bash
npm install
npm run seed          # processes the sample course through the real pipeline
npm run dev
npm test              # core + API
cd contracts && npm install && npm test
npm run test:e2e      # needs playwright; see above
```

The claims in this document that are most worth testing, because they are the
ones a demo would normally fake:

1. Ask the tutor something the course does not cover. It should decline.
2. Open a quiz and search the page source for `correctOptionId`. It is not there.
3. Check a note's "Page 1" chip against the PDF on screen.
4. Delete `.edfirst-data` and re-seed. Nothing is pre-baked; it is all generated.
