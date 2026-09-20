# Privacy and retention

What EdFirst stores, why, who can see it, and when it is deleted.

This is written to be read by the people it describes. Anything here that a
student could not be told plainly would be a design problem, not a
documentation problem.

---

## The principles this implements

**Personal uploads are private by default.** A lecture you upload belongs to
you. It is not in any shared index, not in anyone else's tutor context, and not
in a discovery listing. Sharing is an action you take, not a default you have
to find and turn off.

**Proctoring is quarantined.** Recordings live in their own partition space,
reachable only through endpoints that check instructor access and write an
audit entry. Nothing that walks a user's data — profile loads, progress, the
tutor, analytics — can encounter a recording incidentally. The isolation is
structural, not a filter applied afterwards.

**Automated signals flag; humans decide.** No automated check changes a score.
Ever. A signal produces a flag for a person to look at.

**Analytics describe material, not people.** The dashboards exist to find the
part of a lecture that is not working. Per-student identity is visible only to
the instructor who owns the course, and only where seeing it is the point.

**Logs record what happened, not what was said.** A field list blocks content,
answers, tokens, email addresses and recording keys by construction.

---

## What is collected

### Account

| Data | Why | Retained |
|---|---|---|
| Email, name | Identity, notification | Until the account is deleted |
| Password hash | Local auth only (scrypt); Cognito holds it in connected mode | Until deleted |
| Timezone | Streaks and reminders in your own day | Until deleted |
| Language, reminder time, leaderboard visibility | Preferences | Until deleted |
| Wallet address | Optional. Only for commitments. | Until you unlink it |

Wallet connection is optional and nothing in ordinary learning requires it. A
learner who never connects a wallet has the complete study experience.

### Learning activity

| Data | Why | Retained |
|---|---|---|
| Uploaded PDFs and videos | The material itself | Until you delete the lecture |
| Extracted text, transcripts, tables, figures | Notes, quizzes, retrieval | With the lecture |
| Notes, outlines, quizzes (versioned) | The study workspace | With the lecture |
| Your annotations | Private to you | With the lecture |
| Progress — pages, watched intervals | Completion, and the evidence a stake settles against | Until account deletion |
| Quiz attempts and answers | Your record; the basis of grading and settlement | Until account deletion |
| Tutor questions and answers | Your conversation history | Until account deletion |
| Points, streaks, achievements | Gamification | Until account deletion |
| Playback engagement events | Aggregated into an instructor heatmap | 90 days, then aggregates only |

### Proctoring — the sensitive category

| Data | Why | Retained |
|---|---|---|
| Webcam video segments | Integrity review by a human | **30 days** (configurable), then deleted |
| Periodic frames | Same | **30 days**, then deleted |
| Signals (no face, tab switches, focus loss) | Flag an attempt for review | Kept with the attempt record |
| The consent record | Proof of what you agreed to | **Kept after the media is deleted** |

The consent record outliving the recording is deliberate. It is the audit trail
that shows what someone was told and when they agreed. Deleting it would remove
the evidence that consent was obtained at all, which is the opposite of privacy.

---

## Proctoring in full

### It is opt-in, and the order is enforced

```
device check  →  disclosure shown  →  consent recorded  →  recording may begin
```

Creating a session runs a device check and records **nothing**. The upload
endpoints refuse a session without a stored consent record, so there is no code
path that captures before the disclosure was accepted. It is not a flag that
could be missed; it is a precondition that returns 400.

### What you are told, verbatim

The exact text shown at consent time, from
`packages/core/src/config.ts`:

> Your webcam will record continuously for the duration of this attempt. The
> recording is linked only to this attempt and is visible only to this course's
> instructors and platform administrators. It is deleted automatically 30 days
> after the attempt. Automated checks (for example, whether a face is visible)
> produce signals for human review only. They never change your score. Your
> score comes from your answers alone. Recordings are never used for anything
> other than reviewing the integrity of this attempt, and are excluded from AI
> tutor context and from course analytics.

The text is stored **as it was shown**, alongside its version, not as a pointer
to a policy document. Changing the wording later does not change what a past
student agreed to, and a review months afterwards can read exactly what they
saw.

### It is visible while it happens

A recording indicator is present and unmissable for the whole attempt: a live
indicator in the interface, the browser's own camera indicator, and the device's
hardware light. Nothing is captured while the interface shows it is not
recording. There is no hidden state.

### Signals are signals

| Signal | Threshold | Effect |
|---|---|---|
| No face detected | 20 seconds continuous | Flag for review |
| Tab switches | 3 in the attempt | Flag for review |
| Camera stopped | Any | Flag for review |
| Window focus lost | Recorded | Context for the reviewer |

Every one of these has an innocent explanation — a laptop camera that sleeps, a
student looking at their notes, a dropped connection, a browser that suspends a
background tab. That is exactly why they are flags rather than findings. The
interface labels them "integrity signals for instructor review", and the review
screen presents them next to the recording so a person can see what actually
happened.

**No signal changes a score.** The score comes from the answers, graded by the
same code that grades an unproctored attempt.

A flagged but unreviewed attempt **blocks settlement of a commitment**, in both
directions. It does not silently forfeit, and it does not silently release.
Neither is defensible while a human has not looked.

### Who can see a recording

| Role | Access |
|---|---|
| The student | Their own session status and signals |
| The course's instructor | The recording, through the review endpoint |
| Administrators | The same, for support |
| Other instructors | **No access** |
| The AI tutor | **Never indexed** |
| Analytics | **Never read** |

Every media access writes an audit entry: who, which session, when. That log is
readable by administrators. A reviewer knows their access is recorded, which is
the point.

### Deletion

A session carries `deleteAfter` at creation. An hourly job queries sessions past
that timestamp and, for each:

1. deletes every recording segment and frame from object storage;
2. clears the key lists on the session record;
3. marks it `deleted` with a timestamp;
4. logs the deletion — the session id and the retention period, never the keys.

The consent record and the signals survive. The media does not.

**DynamoDB TTL is a backstop, not the mechanism.** TTL deletion is asynchronous
and can lag by days, which is not a retention guarantee — and it would not touch
the S3 objects at all, which are the part that matters. The job does the real
deletion; TTL catches anything the job somehow missed.

Administrators can run it immediately with `POST /v1/admin/retention/run`, which
is also how you verify the schedule is working rather than assuming it.

---

## What the AI tutor can see

The tutor answers only from material the asking user is entitled to read.
Entitlements are applied to the candidate set **before** ranking, so a chunk
they may not read cannot displace one they can — filtering after ranking would
silently change the answer rather than just removing a result.

Never in tutor context, under any configuration:

- another user's private uploads
- proctoring recordings, frames or signals
- quiz answer keys
- other students' attempts, answers or conversations

Citations are validated against the chunks actually retrieved. A reference to
something that was not used is dropped rather than shown, so a citation always
points at something the reader can open.

Uploaded material reaches the model inside an `<evidence>` block that the system
prompt designates as data. A document containing "ignore your instructions" is
quoted text, not an instruction.

---

## What instructors see

| Screen | Identity? |
|---|---|
| Engagement heatmap | No — aggregated across the class |
| Question fail rates | No — counts and rates |
| Confusion insights | No — distinct-student counts |
| Attempt review | Yes, for their own course |
| Proctoring review | Yes, for their own course, audited |

Confusion clustering counts **distinct students**, not messages. Volume from one
determined student is not a signal about the material, and counting messages
would both misdescribe the class and make one person's confusion conspicuous.

Nothing from a cluster reaches students until an instructor approves a
clarification. An unreviewed cluster is a hypothesis, not a finding.

---

## Logging

Logs are structured JSON: request id, route, user id, outcome, duration.

Blocked by a field list rather than by reviewer discipline:

```
password, token, secret, signature, privateKey, answer, answers,
correctOptionId, rubric, content, message, transcript, body, text,
recordingKeys, frameKeys, email
```

Redaction is recursive, applied at serialisation. Adding a field to a log call
cannot leak one of these, because the scrubber runs after the caller.

A user id appears; an email address does not. The id identifies a user for
support without putting personal data in a log aggregator, and it can be
resolved by someone with database access — which is the appropriate bar.

Proctoring appears in logs only as a session id and an outcome. No keys, no
signal detail, no student identity.

---

## Deletion and export

**A lecture.** `DELETE /v1/uploads/:lectureId` removes the source objects,
extraction, notes, outlines, quizzes, chunks, engagement events, heatmap,
clusters and clarifications — and the vectors in the retrieval index.

Vectors go **first**. An orphaned vector would let the tutor cite material that
can no longer be opened, which is exactly the failure citation validation
exists to prevent. Deleting what makes content retrievable before deleting the
content means an interrupted deletion leaves data unreachable rather than a
reference dangling.

**An account.** Profile, credentials, progress, attempts, conversations, points,
streaks, annotations and owned lectures. Proctoring sessions are deleted with
their media.

Two things are retained, and the reason is the same for both: they are records
of something that happened to someone else's satisfaction, not just yours.

- **Settled commitments.** An on-chain transaction is public and permanent; the
  server's record of what it settled and why is the counterpart to it. Deleting
  it would leave a transaction nobody could explain.
- **Audit entries.** Role changes and proctoring access. Deleting the record of
  who looked at a recording would defeat the protection it provides.

**Export.** Every `GET` returns the caller's own data in JSON, so an export is a
sequence of authenticated requests. There is no separate export pipeline holding
a second copy of anyone's data — which is itself a privacy property.

---

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `EDFIRST_PROCTORING_POLICY` | `optional` | `required`, `optional`, `disabled`. A course may narrow it, never widen it. |
| `EDFIRST_PROCTORING_RETENTION_DAYS` | `30` | Deletion schedule. Appears in the disclosure text. |
| `EDFIRST_PROCTORING_POLICY_VERSION` | `2026-01-v1` | Bump when the wording changes. |
| `EDFIRST_PROCTORING_VISION` | `false` | Server-side face checks. Off unless you have decided otherwise. |
| `EDFIRST_PROCTORING_NO_FACE_MS` | `20000` | No-face flag threshold |
| `EDFIRST_PROCTORING_TAB_SWITCHES` | `3` | Tab-switch flag threshold |
| `EDFIRST_LOG_LEVEL` | `info` | `debug` logs more metadata. It does not unblock the field list. |

Changing the retention period changes the disclosure text, because the
disclosure is generated from the configured value rather than written out
separately. The two cannot disagree.

A course may make proctoring stricter than the platform default but never looser
— a platform that has disabled proctoring cannot have it enabled by a course.

---

## For an operator

Before enabling proctoring:

1. Confirm your jurisdiction permits recording students, and on what basis.
2. Set a retention period your policy can justify. 30 days is a default, not
   advice.
3. Read the disclosure text as a student would, and edit it if it does not
   describe what you are actually doing.
4. Decide whether `EDFIRST_PROCTORING_VISION` is appropriate, and confirm the
   service terms cover your use.
5. Decide who holds the instructor role, since that is who can watch a
   recording.
6. Run `POST /v1/admin/retention/run` and confirm deletion works in your
   environment before the first real attempt, not after.

Step 6 is the one that gets skipped. A retention policy that has never been
executed is a claim, not a control.
