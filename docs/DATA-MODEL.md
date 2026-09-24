# Data model

One table. Composite `pk` / `sk`, two global secondary indexes, TTL on `ttl`.
The local file-backed store implements the same interface — conditional writes,
optimistic versioning, cursor pagination — so what works in demo mode works
against Postgres without a second code path.

Every key shape lives in one module, `apps/api/src/repos/keys.ts`. No route
builds a key inline, which is why this document can claim to be complete.

## Table

| | |
|---|---|
| Partition key | `pk` (string) |
| Sort key | `sk` (string) |
| `gsi1` | `gsi1pk` / `gsi1sk`, projection ALL |
| `gsi2` | `gsi2pk` / `gsi2sk`, projection ALL |
| TTL attribute | `ttl` (epoch seconds) |
| Billing | on-demand |

Two indexes rather than five. Each one is earned by an access pattern that
cannot be served by the main table, and adding an index has a cost in both
money and write amplification, so the ones here are listed with the query that
justifies them.

Common attributes on every item:

| Attribute | Meaning |
|---|---|
| `entity` | Discriminator (`course`, `attempt`, `goal`, …). Also what the admin job listing scans on. |
| `_v` | Optimistic version. `update()` re-reads and retries; a lost write fails rather than silently clobbering. |
| `ttl` | Epoch seconds. Both stores honour it on read and a sweep deletes expired rows, so expiry behaves the same everywhere. |

`ttl` is deliberately *not* how proctoring retention is enforced. Expiring a
row on read does not delete the stored object, and the object is the part that
matters. The scheduled retention job does the deletion, media included, and
`ttl` is a backstop. See
[PRIVACY-RETENTION.md](PRIVACY-RETENTION.md).

---

## Key layout

### Identity and accounts

| Item | pk | sk | Index |
|---|---|---|---|
| User profile | `USER#<userId>` | `PROFILE` | `gsi1: EMAIL#<email> / USER` |
| Credential | `CRED#<email>` | `SECRET` | — |
| Wallet nonce | `USER#<userId>` | `WALLETNONCE` | — (`ttl`) |
| Daily upload quota | `USER#<userId>` | `QUOTA#<localDate>` | — |

Credentials are a separate item from the profile, under their own partition. A
profile read — which happens on nearly every request — never loads a password
hash into memory, so it cannot be logged or serialised by accident.

The wallet nonce carries a `ttl`: a challenge that is never used expires on its
own rather than remaining valid indefinitely.

The quota key is a `LocalDate` in the user's profile timezone, not UTC. A
student in Asia/Kolkata gets a quota that resets at their midnight.

### Courses, enrollment, lectures

| Item | pk | sk | Index |
|---|---|---|---|
| Course | `COURSE#<courseId>` | `META` | `gsi1: OWNER#<ownerId> / COURSE#<createdAt>`<br>`gsi2: VISIBILITY#public / COURSE#<createdAt>` (public only) |
| Enrollment | `COURSE#<courseId>` | `ENROLL#<userId>` | `gsi1: USERENROLL#<userId> / ENROLL#<courseId>` |
| Lecture | `COURSE#<courseId>` | `LECTURE#<order5>#<lectureId>` | `gsi1: LECTURE#<lectureId> / META` |

`gsi2` on a course is written **only when the course is public**. A sparse index
is the cheapest possible access control for a catalogue: a private course is not
in the index at all, so the browse query cannot return it even if the filter
above it were wrong. Defence that is structural beats defence that is a
condition someone must remember to write.

Lecture sort keys are zero-padded to five digits so lexical order is numeric
order, and `Query` returns a course's lectures already in syllabus order without
a sort in application code.

`gsi1` on a lecture exists because a lecture is addressed by its own id
everywhere downstream — the workspace, the pipeline, the tutor — and none of
those callers know the course id.

### Processing

| Item | pk | sk | Index |
|---|---|---|---|
| Processing job | `LECTURE#<lectureId>` | `JOB` | `gsi1: JOBSTATUS#<status> / <updatedAt>` |
| Extraction | `LECTURE#<lectureId>` | `EXTRACTION` | — |
| Asset | `LECTURE#<lectureId>` | `ASSET#<assetId>` | — |
| Outline | `LECTURE#<lectureId>` | `OUTLINE#<version4>` | — |
| Notes | `LECTURE#<lectureId>` | `NOTES#<language>#<version4>` | — |
| Quiz | `LECTURE#<lectureId>` | `QUIZ#<version4>` | `gsi1: QUIZID#<quizId> / <version4>` |
| Chunk | `LECTURE#<lectureId>` | `CHUNK#<chunkId>` | — |

One job per lecture, not one per attempt, and every stage writes its output as
its own item under the same partition. That is what makes stage-level retry
real: retrying quiz generation reads the stored `EXTRACTION` and `OUTLINE#`
items and never touches Transcribe again.

Versions are monotonic and zero-padded, so a `reverse: true` query with
`limit: 1` returns the current version in one read. Old versions stay —
a note referenced by an attempt taken last week still resolves.

`gsi1` on a quiz exists because a submission arrives with a quiz id and nothing
else. Without it, grading would have to scan. (It did, briefly, during
development; the index is the fix.)

### Attempts and grading

| Item | pk | sk | Index |
|---|---|---|---|
| Attempt | `USER#<userId>` | `ATTEMPT#<attemptId>` | `gsi1: QUIZATTEMPT#<quizId> / <submittedAt>#<attemptId>`<br>`gsi2: ATTEMPT#<attemptId> / META` |
| Question aggregate | `QUIZ#<quizId>` | `QAGG#<questionId>` | — |

An attempt lives under the student, because "my attempts" is the common read and
it should be one query against the main table. `gsi1` serves the instructor's
"every attempt at this quiz", ordered by submission time. `gsi2` serves the
review screen, which is reached by attempt id from a notification or a flagged
session and does not know whose attempt it is until it loads it.

Question aggregates are materialised by the scheduled analytics job. The
instructor's fail-rate ranking is one `Query` on `QUIZ#<quizId>` with the
`QAGG#` prefix — it does not read attempts at page load.

### Progress, points, streaks

| Item | pk | sk | Index |
|---|---|---|---|
| Progress | `USER#<userId>` | `PROGRESS#<lectureId>` | — |
| Annotation | `USER#<userId>` | `ANNOT#<lectureId>#<annotationId>` | — |
| Points event | `USER#<userId>` | `PTS#<idempotencyKey>` | `gsi1: POINTS#<courseId> / <at>#<userId>`<br>`gsi2: POINTS#GLOBAL / <at>#<userId>` |
| Streak | `USER#<userId>` | `STREAK` | — |
| Achievement | `USER#<userId>` | `ACH#<code>` | — |
| Leaderboard snapshot | `LEADERBOARD#<scope>#<courseId>` | `<period>` | — |
| Review queue entry | `USER#<userId>` | `REVIEW#<lectureId>#<topic>` | — |

**The points key is the idempotency mechanism.** `PTS#lecture:<lectureId>` is
the same string however many times the completion event fires, and the write
uses `attribute_not_exists(pk)`. A double-click, a retried job and a replayed
queue message all produce the same key and the second write loses. There is no
"have we already awarded this?" read to race against, because the condition *is*
the check.

Both indexes on a points event exist so a leaderboard can be recomputed by
scanning a time range — per course on `gsi1`, platform-wide on `gsi2` — instead
of walking every user partition.

A leaderboard snapshot is a single item holding the whole ranked list. Opening
the leaderboard is one `GetItem`.

### Commitments and chain

| Item | pk | sk | Index |
|---|---|---|---|
| Goal | `USER#<userId>` | `GOAL#<goalId>` | `gsi1: GOAL#<goalId> / META`<br>`gsi2: GOALDEADLINE / <deadline>#<goalId>` |
| Chain transaction | `GOAL#<goalId>` | `TX#<txHash>` | — |
| Settlement lock | `GOAL#<goalId>` | `SETTLE#<idempotencyKey>` | — |

`gsi2` is what the settlement sweep queries: every goal whose deadline has
passed, in deadline order, across all users, without a scan.

The settlement lock is claimed with a conditional write **before** anything is
submitted to the chain. Losing that write means another worker is already
settling this goal, and the caller stops rather than broadcasting a second
transaction. Combined with the contract's own duplicate-settlement guard, that
is two independent defences against paying twice — which is appropriate, since
the failure is irreversible.

Each transaction is a separate item keyed on its hash, so the history reads as
a list rather than a field that gets overwritten.

### Tutor

| Item | pk | sk | Index |
|---|---|---|---|
| Conversation | `USER#<userId>` | `CONV#<conversationId>` | — |
| Message | `CONV#<conversationId>` | `MSG#<createdAt>#<messageId>` | `gsi1: LECTUREQ#<lectureId> / <createdAt>#<messageId>` (questions only) |

The `gsi1` projection is written only for **student questions**, never answers.
Confusion clustering reads what students asked; it has no business reading what
the tutor replied, and a sparse index means it structurally cannot.

Messages sort by timestamp inside a conversation, so a transcript is one query
and pagination is the natural cursor.

### Analytics

| Item | pk | sk | Index |
|---|---|---|---|
| Engagement event | `LECTURE#<lectureId>` | `EVT#<at>#<eventId>` | — |
| Heatmap | `LECTURE#<lectureId>` | `HEATMAP` | — |
| Confusion cluster | `LECTURE#<lectureId>` | `CFZ#<clusterId>` | — |
| Clarification | `LECTURE#<lectureId>` | `CLAR#<clarificationId>` | — |

Events are written in client-batched groups and read only by the scheduled
aggregation job, over a time range on the sort key. The heatmap the instructor
opens is the single `HEATMAP` item — one read, and its cost does not grow with
enrollment.

### Peer explanations

| Item | pk | sk | Index |
|---|---|---|---|
| Explanation | `LECTURE#<lectureId>` | `PEER#<explanationId>` | `gsi1: PEERSTATUS#<status> / <createdAt>#<id>`<br>`gsi2: PEER#<explanationId> / META` |
| Vote | `PEER#<explanationId>` | `VOTE#<userId>` | — |

A vote's key contains the voter, so one person votes once by construction rather
than by a uniqueness check. `gsi1` is the moderation queue: pending items in
submission order.

### Proctoring

| Item | pk | sk | Index |
|---|---|---|---|
| Session | `PROCTOR#<sessionId>` | `META` | `gsi1: COURSEPROCTOR#<courseId> / <startedAt>#<id>`<br>`gsi2: PROCTORRETENTION / <deleteAfter>` |

Proctoring sits in **its own partition space**, not under the student. Nothing
that walks a `USER#` partition — profile loads, progress, the tutor, analytics
aggregation — can encounter a proctoring record incidentally. The separation is
the access control, not a filter applied afterwards.

`gsi2` is the retention sweep: sessions ordered by deletion date, so the job
queries a range rather than scanning.

### Localisation and audio

| Item | pk | sk |
|---|---|---|
| Translation | `TRANSLATION#<kind>#<sourceId>#<version4>` | `LANG#<language>` |
| Audio | `AUDIO#<noteId>#<version4>` | `<language>#<voice>` |

**The source version is in the partition key**, which is the whole cache
invalidation strategy. Regenerating notes produces version 2; a lookup for
version 2's Hindi translation misses and re-translates. A stale translation
cannot be served, because it is not addressable by the new version. No
invalidation logic to get wrong, no TTL to tune.

Audio is keyed on note version, language *and* voice, so changing the configured
voice does not serve audio in the old one.

### Operations

| Item | pk | sk |
|---|---|---|
| Notification | `USER#<userId>` | `NOTIF#<createdAt>#<id>` |
| Audit entry | `AUDIT#<day>` | `<at>#<auditId>` |
| Platform settings | `PLATFORM` | `SETTINGS` |

Audit entries are partitioned by day, which bounds partition size and makes
"what happened on the 14th" a single query.

---

## Access patterns

Every read the application performs, and what serves it. Nothing here is a
table scan except the two rows that say so.

| # | Pattern | Query |
|---|---|---|
| 1 | Sign in by email | `gsi1` = `EMAIL#<email>` |
| 2 | Load a profile | Get `USER#<id>` / `PROFILE` |
| 3 | A student's courses | `gsi1` = `USERENROLL#<userId>` |
| 4 | An instructor's courses | `gsi1` = `OWNER#<userId>` |
| 5 | Browse public courses | `gsi2` = `VISIBILITY#public`, reverse, paged |
| 6 | Course roster | Query `COURSE#<id>`, prefix `ENROLL#` |
| 7 | Lectures in order | Query `COURSE#<id>`, prefix `LECTURE#` |
| 8 | A lecture by id | `gsi1` = `LECTURE#<id>` |
| 9 | Processing status | Get `LECTURE#<id>` / `JOB` |
| 10 | Admin job queue by status | `gsi1` = `JOBSTATUS#<status>`, reverse |
| 11 | Current outline / notes / quiz | Query `LECTURE#<id>`, prefix, reverse, limit 1 |
| 12 | A specific version | Get the exact padded sort key |
| 13 | Quiz by id (grading) | `gsi1` = `QUIZID#<quizId>`, reverse, limit 1 |
| 14 | Chunks for indexing or deletion | Query `LECTURE#<id>`, prefix `CHUNK#` |
| 15 | My attempts | Query `USER#<id>`, prefix `ATTEMPT#` |
| 16 | Attempt by id (review) | `gsi2` = `ATTEMPT#<id>` |
| 17 | All attempts at a quiz | `gsi1` = `QUIZATTEMPT#<quizId>`, paged |
| 18 | Question fail rates | Query `QUIZ#<id>`, prefix `QAGG#` |
| 19 | Progress in a lecture | Get `USER#<id>` / `PROGRESS#<lectureId>` |
| 20 | All my progress | Query `USER#<id>`, prefix `PROGRESS#` |
| 21 | My annotations on a lecture | Query `USER#<id>`, prefix `ANNOT#<lectureId>#` |
| 22 | Award points idempotently | Conditional put on `PTS#<key>` |
| 23 | My points history | Query `USER#<id>`, prefix `PTS#`, reverse |
| 24 | Recompute a course leaderboard | `gsi1` = `POINTS#<courseId>`, sort-key range |
| 25 | Recompute the global leaderboard | `gsi2` = `POINTS#GLOBAL`, sort-key range |
| 26 | Read a leaderboard | Get `LEADERBOARD#<scope>#<courseId>` / `<period>` |
| 27 | My streak | Get `USER#<id>` / `STREAK` |
| 28 | My commitments | Query `USER#<id>`, prefix `GOAL#` |
| 29 | Goal by id | `gsi1` = `GOAL#<goalId>` |
| 30 | Goals due for settlement | `gsi2` = `GOALDEADLINE`, range to now |
| 31 | Claim a settlement | Conditional put on `SETTLE#<idempotencyKey>` |
| 32 | Transactions for a goal | Query `GOAL#<id>`, prefix `TX#` |
| 33 | My conversations | Query `USER#<id>`, prefix `CONV#`, reverse |
| 34 | A transcript | Query `CONV#<id>`, prefix `MSG#` |
| 35 | Questions asked about a lecture | `gsi1` = `LECTUREQ#<lectureId>`, range |
| 36 | Aggregate engagement | Query `LECTURE#<id>`, prefix `EVT#`, range |
| 37 | Read a heatmap | Get `LECTURE#<id>` / `HEATMAP` |
| 38 | Confusion clusters | Query `LECTURE#<id>`, prefix `CFZ#` |
| 39 | Published clarifications | Query `LECTURE#<id>`, prefix `CLAR#` |
| 40 | Peer explanations on a lecture | Query `LECTURE#<id>`, prefix `PEER#` |
| 41 | Moderation queue | `gsi1` = `PEERSTATUS#pending` |
| 42 | Has this user voted? | Get `PEER#<id>` / `VOTE#<userId>` |
| 43 | Proctoring session | Get `PROCTOR#<id>` / `META` |
| 44 | Sessions to review in a course | `gsi1` = `COURSEPROCTOR#<courseId>` |
| 45 | Retention sweep | `gsi2` = `PROCTORRETENTION`, range to now |
| 46 | Cached translation | Get `TRANSLATION#<kind>#<id>#<v>` / `LANG#<lang>` |
| 47 | Cached audio | Get `AUDIO#<noteId>#<v>` / `<lang>#<voice>` |
| 48 | My notifications | Query `USER#<id>`, prefix `NOTIF#`, reverse |
| 49 | Audit for a day | Query `AUDIT#<day>` |
| 50 | Platform settings | Get `PLATFORM` / `SETTINGS` |
| 51 | Admin: all items of a kind | **Scan** on `entity`, capped. Admin screens only. |
| 52 | Delete a lecture's artifacts | Query then `deleteMany`, per prefix |

Two of these are worth calling out as the places this design would need revising
at scale: #51 is a genuine scan, bounded by an explicit limit and reachable only
from administrator screens; #24/#25 read a time range of points events, which is
fine at the sizes this serves but would want a rolling aggregate rather than a
recompute if a course had a hundred thousand learners.

---

## Pagination

`query()` takes `limit` and `cursor` and returns `{ items, cursor }`. The cursor
is base64url and opaque — the last sort key seen. Callers never construct or
parse one; an absent cursor means the end of the results, which is the only
signal any caller needs.

Offset pagination is not offered. Key-set pagination is what a single-table
design can serve efficiently at any depth, and offering an offset the store
would have to emulate by scanning would invite code that degrades quietly as
the table grows.

---

## Consistency and concurrency

Three mechanisms, each chosen for what it protects:

**Conditional put** (`ifNotExists`) for anything that must happen once. Points
awards, settlement claims. The key encodes the identity of the action, so a
retry produces the same key and loses the race rather than duplicating the
effect.

**Optimistic versioning** (`_v`) for read-modify-write. Progress is the case
that matters: two tabs playing the same video both extend the watched-interval
set, and last-write-wins would lose one of them. `update()` re-reads and
reapplies on conflict.

**Immutable versions** for content. Notes and quizzes are never edited in place;
regeneration writes a new version. An attempt records the version it was taken
against, and a commitment freezes one at creation. Nothing an instructor does
later can change what a student was graded on or what a stake was staked against.

Reads are eventually consistent by default. The places that cannot tolerate that
— reading a settlement lock, reading back a conditional write — use a strongly
consistent read on the main table. GSIs are eventually consistent and cannot be
made otherwise, which is why no correctness decision is ever made from an index
read: indexes serve listings, and the authoritative item is fetched from the
main table before anything is decided on it.

---

## Deletion

Deleting a lecture removes, in this order: chunks (and their vectors in the
retrieval index), extraction, assets in object storage, notes, outlines,
quizzes, engagement events, heatmap, clusters, clarifications, peer
explanations, and finally the lecture item.

Vectors go **first**. An orphaned vector would let the tutor cite material the
user can no longer open — a citation to nothing, which is exactly the failure
the citation validation exists to prevent. Deleting the record that makes
content retrievable before deleting the content itself means an interrupted
deletion leaves data that is unreachable, rather than a reference that dangles.

Attempts are retained by design: they are the learner's record and the evidence
a settled commitment rested on. They reference a lecture id that may no longer
resolve, and the interface says "content removed" rather than failing.
