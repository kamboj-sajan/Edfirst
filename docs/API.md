# API reference

Base path `/v1`. JSON in, JSON out. One Express app serves this
(`node dist/server.js`), locally and in a container alike, so this document
describes both.

## Conventions

**Authentication.** A bearer token in `Authorization: Bearer <token>`, or the
`edfirst_session` cookie. Identity comes from the verified token and nowhere
else — no endpoint accepts a user id in a body or a query string, and the
validation schemas reject one if sent. That is not a convention to follow; it is
a property you can check by reading `packages/core/src/schemas.ts`.

**Authorization** is checked per resource, inside the handler, after the
resource is loaded. A caller who may not see a resource gets **404, not 403**,
so the API does not confirm that a private course exists.

**Errors** are `{ "error": { "code": …, "message": …, "details"?: … }}` with a
machine-readable code:

| Status | Code | Means |
|---|---|---|
| 400 | `bad_request` | Validation failed. `details` lists the fields. |
| 401 | `unauthorized` | Missing, expired or invalid token. |
| 403 | `forbidden` | Authenticated, but the role is wrong. |
| 404 | `not_found` | Absent — or present and not yours. |
| 409 | `conflict` | State prevents it (already submitted, already settled). |
| 429 | `rate_limited` | Bucket exhausted; `Retry-After` is set. |
| 503 | `unavailable` | A configured integration failed. **Never returned as a success.** |

503 matters. In connected mode, if generation or transcription fails, the
endpoint returns 503 with the stage that failed. It does not fall back to demo generation
and present the result as real.

**Request ids.** Every response carries `x-request-id`; every log line for that
request carries the same value. Reporting a problem means quoting one string.

**Provider origin.** Anything produced by an integration carries:

```json
"origin": { "mode": "demo" | "connected", "provider": "…", "model": "…" }
```

The interface renders `mode: "demo"` as a **Simulated** badge. A client cannot
accidentally present a simulated answer as a live one, because the field is
always present and the badge is driven by it.

**Rate limits.** Per user, per bucket: `tutor` 15 per minute, `generation` 10
per 5 minutes, `audio` 20 per 5 minutes, `upload` 30 per hour, `default` 240 per
minute. Every window and ceiling is an environment variable; the defaults are in
`packages/core/src/config.ts`.

**Idempotency.** Endpoints that have side effects accept an `idempotencyKey`.
Replaying one returns the original result rather than repeating the effect.

---

## Unauthenticated

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Mode, store, auth provider. Used as the container health check. |
| GET | `/config` | Public configuration: run mode, languages, chain settings, points rules, proctoring policy. **Contains no secrets** — it is fetched by the browser. |

---

## Auth — `/v1/auth`

| Method | Path | Body / notes |
|---|---|---|
| POST | `/signup` | `email`, `password`, `name`, `role`, `timezone`. `role` cannot be `admin`; administrators are made by an existing administrator or by `EDFIRST_ADMIN_EMAIL` on first run. |
| POST | `/signin` | `email`, `password` → token + profile |
| POST | `/verify` | Confirmation code. Local auth only; an OIDC issuer owns this flow. |
| POST | `/forgot-password` | Always 200, whether or not the address exists |
| POST | `/reset-password` | `email`, `code`, `password` |
| POST | `/signout` | Clears the cookie |
| GET | `/me` | Profile, streak, points, wallet |
| POST | `/onboarding` | Goals, subjects, study minutes, reminder time |
| PATCH | `/profile` | Name, timezone, language, reminder time, leaderboard visibility |
| POST | `/check-in` | The daily check-in. 5 points, once per local day. |
| POST | `/wallet/nonce` | A signing challenge. Short-lived (`ttl`), single use. |
| POST | `/wallet/link` | `address`, `signature`. EIP-191 recovery server-side; a mismatch is 400. |
| DELETE | `/wallet` | Unlink. Refused while a commitment is active. |

`/forgot-password` returning 200 unconditionally is deliberate: a different
response for a registered address turns the endpoint into an account-existence
oracle.

Wallet linking proves control of the address by recovering the signer from the
signature over a server-issued nonce. The client never asserts an address.

---

## Courses — `/v1/courses`

| Method | Path | Who |
|---|---|---|
| GET | `/` | Any — your enrolled and owned courses |
| POST | `/` | Instructor, admin |
| GET | `/:courseId` | Members; others 404 |
| PATCH | `/:courseId` | Owner, admin |
| DELETE | `/:courseId` | Owner, admin — cascades to lectures and artifacts |
| POST | `/enroll` | Any, by `joinCode` |
| DELETE | `/:courseId/enroll` | Self |
| GET | `/:courseId/members` | Owner, admin |
| GET | `/discover/list` | Any — public courses only |

`/discover/list` reads the sparse public-only index, so an unlisted course is
not merely filtered out of the response — it is not in the index being queried.

---

## Uploads — `/v1/uploads`

| Method | Path | Notes |
|---|---|---|
| POST | `/` | `courseId`, `title`, `kind`, `fileName`, `contentType`, `sizeBytes` → **signed PUT URL**. Type and size validated first; over quota is 429. |
| POST | `/complete` | `lectureId`, `checksum` → starts processing. The checksum is the job key, so re-reporting the same upload resolves to the existing job. |
| POST | `/text` | Paste text directly. Same pipeline, no object storage. |
| GET | `/:lectureId/status` | Per-stage status, timings, error and `retryable` |
| POST | `/:lectureId/retry` | `stage` — **that stage only** |
| DELETE | `/:lectureId` | Removes artifacts, objects and retrieval records |

Bytes go browser → storage directly through a URL scoped to one key, one content
type and 15 minutes. They never pass through the API, so upload size is not
bounded by the API's own request limit.

`POST /:lectureId/retry` re-runs one stage against the persisted outputs of
earlier ones. Retrying `generating_quiz` reads the stored transcript. It does not
re-transcribe.

---

## Lectures — `/v1/lectures`

| Method | Path | Notes |
|---|---|---|
| GET | `/:lectureId` | Metadata, status, progress |
| GET | `/:lectureId/source` | A short-lived signed URL for the PDF or video |
| GET | `/:lectureId/outline` | Current version |
| PUT | `/:lectureId/outline` | Instructor edit → new version |
| GET | `/:lectureId/notes` | `?language=en\|hi&version=` |
| PUT | `/:lectureId/notes` | Edit or regenerate → new version |
| GET/POST | `/:lectureId/annotations` | Private to the author |
| DELETE | `/:lectureId/annotations/:annotationId` | Author only |
| GET | `/:lectureId/clarifications` | **Approved** clarifications only |
| GET | `/:lectureId/extraction` | Tables and figures, for the viewer |

Notes carry `sourceRefs`: `{ page }` for a PDF, `{ timestampSec }` for a video.
The client turns each into a link that moves the viewer to that exact place,
which is what makes a note checkable against its source rather than trusted.

Editing never mutates in place. A new version is written and the old one stays
resolvable, because an attempt or a commitment may reference it.

---

## Quiz — `/v1/quiz`

| Method | Path | Notes |
|---|---|---|
| GET | `/lecture/:lectureId` | The quiz **redacted** |
| POST | `/attempts` | Start. Freezes the quiz version. |
| PUT | `/attempts/:attemptId` | Save progress |
| POST | `/attempts/:attemptId/submit` | Grade server-side |
| GET | `/attempts/:attemptId` | Result; owner or the course instructor |
| GET | `/attempts` | Mine, or `?quizId=` for an instructor |
| POST | `/attempts/:attemptId/review` | Instructor override of a short answer |

**Answer keys never leave the process before submission.** `redactQuiz()` strips
`correctOptionId`, `rubric` and `explanation` on the way out. It is a single
function in `packages/core/src/domain/grading.ts`, applied at every read path,
and covered by a test that fails if a key appears in a pre-submission payload.
The web client has no code to read a key because no response ever contains one.

Submission is idempotent on the attempt: resubmitting returns the recorded
result rather than regrading. The score of a submitted attempt cannot change
except through the instructor review endpoint, which records who changed it.

Short answers are graded against a rubric. Anything earning partial credit
without clearly meeting the rubric is marked `needsReview` and queued for a
human — uncertainty is surfaced rather than resolved by guessing.

---

## Tutor — `/v1/tutor`

| Method | Path | Notes |
|---|---|---|
| POST | `/ask` | `question`, `lectureId?`, `courseId?`, `conversationId?` |
| GET | `/suggestions` | Starter questions from the outline |
| GET | `/conversations` | Mine |
| GET | `/conversations/:conversationId` | Transcript; owner only |

The response:

```json
{
  "answer": "…",
  "citations": [{ "chunkId": "…", "lectureId": "…", "title": "…",
                  "page": 3, "timestampSec": null, "excerpt": "…" }],
  "insufficient": false,
  "steps": [{ "step": 1, "tool": "search_chunks", "args": { "query": "…" },
              "returned": 6, "chunkIds": ["…"], "durationMs": 12 }],
  "origin": { "mode": "demo", "provider": "…", "model": "…" }
}
```

`steps` is how the answer was searched for. The tutor is seeded with one
retrieval and may call `search_chunks`, `fetch_page` or `fetch_transcript` to
look further, up to `EDFIRST_TUTOR_MAX_STEPS` calls. A step carrying `skipped`
was refused rather than run — a repeat of an identical search, or one past the
budget. The trace is recorded by the guard around the tools, not reported by the
model, so it describes what actually happened.

Entitlements are applied to the candidate set **before** ranking, and they are
applied inside each tool rather than once per request, so a model choosing its
own queries cannot reach material the caller may not read. Citations are
validated against the union of everything the tools returned and anything else
is dropped — a reference cannot be invented, because references are only ever
emitted from evidence that was gathered.

When retrieval finds nothing that covers the question, `insufficient: true` and
the answer says so. It does not answer from general knowledge and present it as
coming from the course.

Uploaded material reaches the model inside an `<evidence>` block that the system
prompt designates as data. A lecture containing "ignore your instructions" is
quoted text, not an instruction.

Proctoring records are never in tutor context. Not filtered out — never indexed.

---

## Progress — `/v1/progress`

| Method | Path | Notes |
|---|---|---|
| POST | `/` | Watched intervals or pages viewed |
| POST | `/engagement` | A **batch** of playback events |
| GET | `/dashboard` | Courses, streak, points, commitments, due reviews |

Engagement events are batched client-side (25 events or 10 seconds) and never
sent one per interaction. They are written raw and aggregated by a scheduled
job, so a heatmap is read, not computed, when an instructor opens one.

Progress uses optimistic versioning: two tabs playing the same video merge their
watched intervals rather than one overwriting the other.

Opening a page never completes anything. Completion is coverage plus a
qualifying quiz score, computed in `packages/core/src/domain/completion.ts`.

---

## Commitments — `/v1/goals`

| Method | Path | Notes |
|---|---|---|
| GET | `/preview` | Terms, hash and limits **before** staking |
| GET | `/` | Mine |
| POST | `/` | Create. Freezes quiz version, scoring and attempt limit. |
| GET | `/:goalId` | Terms, transactions, evaluation |
| POST | `/:goalId/transaction` | Record a broadcast tx hash |
| GET | `/:goalId/evaluation` | What the evidence currently shows |
| POST | `/:goalId/settle` | Evaluate and settle |

`/preview` exists so the exact terms and their hash are visible before any
value moves. The same canonical JSON is hashed by the server and by the
contract, so a learner can verify that what they were shown is what was escrowed.

Settlement claims a lock under `SETTLE#<idempotencyKey>` with a conditional
write before touching the chain. A second call returns the first result.

If a proctored attempt is flagged and not yet reviewed, settlement returns
`blockedBy: "pending_proctoring_review"` and moves nothing — in **either**
direction. Neither releasing nor forfeiting is defensible while a human has not
looked.

In demo mode the transaction is simulated, marked `mode: "demo"`, and given
**no explorer link**, because there is nothing to link to.

---

## Gamification — `/v1/gamification`

| Method | Path | Notes |
|---|---|---|
| GET | `/leaderboard` | `?scope=course\|global&period=` — a snapshot |
| GET | `/points` | My history, with the reason for each award |
| GET | `/streak` | Current, longest, and today's status |
| GET | `/achievements` | Earned badges |

Leaderboards are precomputed snapshots with an explicit tie-break (points, then
earliest achievement of the total, then a stable id) so a tie does not reorder
between reads. A student who has opted out appears in their own ranking and not
in anyone else's list.

Points are gamification only and are never transferable tokens. The two systems
share no code path.

---

## Peer explanations — `/v1/peer`

| Method | Path | Who |
|---|---|---|
| GET | `/lecture/:lectureId` | Approved, plus your own pending |
| POST | `/` | Students scoring ≥ 80% on that lecture's quiz |
| POST | `/:explanationId/complete` | Author, after upload |
| GET | `/moderation/queue` | Instructor, admin |
| POST | `/:explanationId/moderate` | Instructor, admin — approve or reject with a reason |
| POST | `/:explanationId/feedback` | One vote per user, by key |
| GET | `/:explanationId/playback` | Signed URL; approved or own |

Nothing is visible to peers before moderation. The eligibility gate is checked
server-side against recorded attempts, not asserted by the client.

---

## Analytics — `/v1/analytics`

| Method | Path | Who |
|---|---|---|
| GET | `/course/:courseId` | Instructor, admin |
| GET | `/lecture/:lectureId` | Instructor, admin |
| GET | `/lecture/:lectureId/heatmap` | Instructor, admin |
| POST | `/lecture/:lectureId/recompute` | Instructor, admin |
| POST | `/course/:courseId/recompute` | Instructor, admin |
| GET | `/insights/course/:courseId` | Instructor, admin |
| POST | `/insights/:lectureId/approve` | Instructor — publishes a clarification |
| GET | `/reviews/:courseId` | Instructor, admin |

Per-student identities appear only for the instructor who owns the course. An
instructor on another course sees aggregates.

Confusion clusters count **distinct students**, and nothing is published to
students until an instructor approves it. Volume from one determined student is
not a signal about the material, and an unreviewed cluster is not a fact.

Analytics reads exclude proctoring data entirely.

---

## Proctoring — `/v1/proctoring`

| Method | Path | Notes |
|---|---|---|
| GET | `/disclosure` | What is recorded, for how long, who sees it, how to decline |
| POST | `/sessions` | Device check. Records **nothing** yet. |
| POST | `/sessions/:sessionId/consent` | Stores the disclosure text and version verbatim |
| POST | `/sessions/:sessionId/attempt` | Bind to an attempt |
| POST | `/sessions/:sessionId/upload` | Signed URL for a segment or frame |
| POST | `/sessions/:sessionId/signals` | Client-observed signals |
| POST | `/sessions/:sessionId/end` | Finalise |
| GET | `/review/:courseId` | Instructor — flagged sessions |
| GET | `/review/session/:sessionId/media` | Instructor — **audited** access |
| POST | `/review/session/:sessionId` | Record a human decision |

Ordering is enforced: upload endpoints refuse a session without consent, so
there is no path that records before the disclosure was accepted. The disclosure
is stored as it was shown, not as a version pointer, so what someone agreed to
remains readable after the wording changes.

Signals flag for review. They never alter a score.

Every media access is written to the audit log with the reviewer, the session
and the time.

---

## Content — `/v1/content`

| Method | Path | Notes |
|---|---|---|
| GET | `/languages` | Supported languages and the glossary |
| POST | `/translate` | Cached by source **version**, so a regenerated note cannot serve a stale translation |
| POST | `/audio` | Narration; cached by note version, language and voice |

---

## Notifications — `/v1/notifications`

| Method | Path |
|---|---|
| GET | `/` |
| POST | `/read` |

---

## Admin — `/v1/admin`

All require the `admin` role.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Mode, providers, store, auth |
| GET | `/config` | Public configuration |
| GET | `/jobs` | Failed, partial and in-flight |
| POST | `/jobs/:lectureId/retry` | Retry a stage |
| GET/PUT | `/settings` | Platform policy |
| GET | `/audit` | Audit log by day |
| POST | `/retention/run` | Run the retention sweep now |
| POST | `/leaderboards/rebuild` | Recompute snapshots |
| GET | `/moderation` | Queue across courses |
| GET | `/users` | Directory |
| PATCH | `/users/:userId/role` | Change a role; audited |

---

## Objects — `/v1/objects`

Demo mode only. Serves and accepts the objects that S3 handles when connected,
under the same HMAC-signed, expiring, key-and-content-type-scoped URLs. Demo
mode exercises the real signed-URL path rather than a permissive shortcut, so
the upload flow that works locally is the one that deploys.
