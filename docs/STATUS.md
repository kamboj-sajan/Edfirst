# Status: what works, what does not

An honest inventory. "Works" here means *verified running*, not *written*. Where
something is partial or missing, it says so and says why.

Verification standing at the time of writing:

```
packages/core       42/42 unit tests pass
apps/api            20/20 integration tests pass (real HTTP, real store)
contracts           29/29 Hardhat tests pass
all five packages   typecheck clean
apps/web            builds, 29 routes
browser pass        13/15 checks pass — the two failures are listed below
```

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
| Tutor declines out-of-scope questions | Working | Browser pass: mercury question declined |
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
| Polly audio cached by note version/voice/language | Working | Demo provider |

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
| SAM template (Lambda, Step Functions, DynamoDB, S3, CloudFront, alarms) | Written, **not deployed** |
| Step Functions definition with per-stage retry | Written |
| `.env.example`, no secrets, verified chain values | Complete |
| Architecture, data model, API, connected setup, deployment, privacy | Complete |

---

## Known gaps

**These are the honest ones. None is hidden behind a stub that pretends to work.**

### Two browser-pass failures, both real

1. **A text lecture's source panel shows "The source text could not be
   loaded."** The cause is found and is not in the viewer: the local data
   directory resolves relative to the working directory, so `npm run seed`
   (which npm runs from `apps/api/`) and a server started from the repository
   root use *different* directories. The database is found because it was
   seeded into whichever one the server uses; the uploaded objects are not. The
   fix is to anchor the default data directory to the repository root, which
   was in progress when this was written. PDF and video lectures are
   unaffected when server and seed share a directory.

2. **The browser check for a note's source reference used a case-sensitive
   pattern** and missed the "Page 1" chip that is present and working on
   screen. That is a test bug, not a product bug — but the check is currently
   red and is reported as red rather than quietly relaxed.

### Not run against real services

Connected mode is implemented against the real SDKs and is **not verified
end to end against a live AWS account or a live testnet.** The code paths
exist, the configuration is documented, and the failure behaviour is
deliberate (a missing value is a startup error; a failed call is a 503). But
"implemented" is not "proven", and this section is where that distinction
belongs. Specifically unverified:

- Cognito token verification against a real user pool
- Transcribe and Textract on real media
- Bedrock Converse with real model ids
- OpenSearch k-NN against a real domain
- Rekognition face-presence signals
- The SAM stack deploying cleanly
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

- **Markdown heading markers leak into some note bodies** for pasted-text
  lectures (`## Spread The range is…`). Cosmetic, visible in the seeded course,
  in `derivePassages`.
- **Playwright is not a dependency.** `npm run test:e2e` says how to install it.
  It was installed here with `--no-save`.
- **No favicon**, so the browser logs a 404.
- **The e2e journey does not yet submit a quiz or complete a stake**; it opens
  both screens and asserts the key is absent, but the full round-trip is
  covered by integration tests rather than in the browser.
- **`DEMO-WALKTHROUGH.md` is not written.** This document and the other six are.
- **Points recompute reads a time range of events.** Fine at these sizes, would
  want a rolling aggregate at a hundred thousand learners. Noted in the data
  model.
- **One genuine table scan**, bounded and administrator-only, for the admin
  listings.

---

## What is deliberately not built

- **No email delivery.** SNS is wired; there is no SMTP path. In-app
  notifications are complete.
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
