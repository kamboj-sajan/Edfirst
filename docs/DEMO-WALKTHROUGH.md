# Demo walkthrough: five minutes

A scripted tour of the parts a demo would normally fake. Every step below is
something you can check yourself, and each says what you should see and what a
faked version would look like instead.

Everything here runs in **demo mode**: no credentials, deterministic local
providers. The interface labels anything produced that way as **Simulated**.

To watch before running it, a one-minute recording of this tour is at the top
of the [README](../README.md#demo), with stills in [demo/](demo/).

---

## Before you start

You need **Node 22** (the repository's `.nvmrc`). `package.json` allows
`>=20.11`, but PDF processing calls `Promise.withResolvers`, which Node 20 does
not have, so on Node 20 the PDF lecture ends up *failed*. For the video
lecture's frame extraction you also need **`ffmpeg` on the PATH**; without it that
lecture is *partially ready* and says why. Both messages are honest reports of a
missing prerequisite, not a bug in the tour.

```bash
npm install
npm run seed     # builds, then runs the sample course through the real pipeline
npm run dev      # web http://localhost:3000, API :4000
```

Sign in at <http://localhost:3000/signin> as `student@edfirst.demo`, password
`LearnSmarter2026`. Open the course **Reading Data: Summarising and Comparing
Distributions**.

If a lecture on the course page is not *ready*, its status says which stage
stopped and why. Steps 1, 2, 4 and 5 only need the first lecture, *Describing
one number well*.

---

## 1. Ask the tutor something the course does not cover (about 45 s)

Open **Tutor** and ask:

> What is the boiling point of mercury?

**You should see** a warning badge, *Not covered by your material*, and an
answer that says the material does not contain enough information, with **no
Sources row**. It says it would rather decline than guess.

**Why it matters.** A tutor that answers everything is a tutor that invents.
Here the refusal is decided from the retrieved evidence, and the answer carries
no citations because there is nothing to cite. The API returns
`insufficientEvidence: true` and an empty citation list; an integration test
asserts exactly that.

## 2. Ask it something it does cover, and read the sources (about 60 s)

Ask:

> What does this course say about the median?

**You should see** an answer assembled from the lectures' own sentences, and a
**Sources** row of chips under it.

Two honest observations:

- Demo-mode answers are **extractive**: sentences lifted from the material, not
  written prose. Expect the occasional loosely related line among them (a
  welcome sentence from the box-plot lecture can appear). That is the demo
  generator, not the retrieval design.
- Every chip points at a chunk that was actually retrieved. Citations are
  validated against that set, so the tutor cannot cite something it did not
  read.

## 3. Check a note's page chip against the PDF (about 60 s)

Open the lecture **Summarising and comparing distributions**. In the notes,
click a **Page N** chip.

**You should see** the source viewer jump to that page of the PDF. Read the
note's claim, then read the page. They should agree.

**Why it matters.** Notes with source references are only worth having if the
reference is checkable. The chip is the check.

*Needs Node 22; see above.* Verified: the PDF's notes carry references to pages
1, 2 and 3. For the pasted-text lecture the chips also read "Page 1", but its
source panel shows the text itself rather than a PDF, so use the PDF lecture here.

## 4. Search the quiz for the answer key (about 60 s)

Open **Describing one number well**, then its quiz, and start an attempt. Open
your browser's developer tools, go to the **Network** tab, and look at the quiz
and attempt responses. Search each for `correctOptionId`, `rubric` and
`explanation`.

**You should find nothing.** The same check from the command line, with the API
running:

```bash
JAR=/tmp/edfirst.jar
curl -s -c $JAR -H 'content-type: application/json' \
  -d '{"email":"student@edfirst.demo","password":"LearnSmarter2026"}' \
  http://localhost:4000/v1/auth/signin > /dev/null

COURSE=$(curl -s -b $JAR http://localhost:4000/v1/courses \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).courses[0].courseId')
LECTURE=$(curl -s -b $JAR http://localhost:4000/v1/courses/$COURSE \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).lectures[0].lectureId')

curl -s -b $JAR http://localhost:4000/v1/quiz/lecture/$LECTURE | grep -c correctOptionId
# 0
```

(`courses[0]` is the seeded course on a fresh seed. If you have uploaded
courses of your own, pick the id you want from the first response.)

Note the Network tab rather than *View Source*: the quiz is rendered in the
browser from an API response, so the page's own HTML never contained it either
way. The response is what would leak, and it does not.

Submit the attempt and the result screen then shows explanations. That is by
design: the key is released by grading, on the server, after submission.

## 5. Find the Simulated labels (about 30 s)

Open **Goals** (the commitments screen) and the **Tutor**. Anything produced by a
demo provider (generated text, a simulated chain transaction) carries a
**Simulated** badge. Simulated transactions are never given an explorer link.

**Why it matters.** Demo mode is a working product, not a stub, but it must
never pass a simulated result off as a live one.

## 6. Switch to the instructor and see a flag waiting for a human (about 60 s)

Sign out and sign in as `instructor@edfirst.demo`.

- **Analytics** shows the engagement heatmap and per-question fail rates,
  computed from the seeded activity.
- **Proctoring** shows a flagged attempt **waiting for review**. Nothing has
  changed that attempt's score: automated signals flag for a human and never
  alter a result, and a flagged, unreviewed attempt blocks settlement until
  someone reviews it.

---

## Reset and prove nothing is pre-baked

```bash
rm -rf .edfirst-data
npm run seed
```

The data directory lives at the repository root. Everything in it is generated
by the pipeline on that run.

## What this tour does not show

Connected mode (a real Postgres database, the Gemini API and a live EDU Chain
testnet) is implemented
but **not verified end to end**. [STATUS.md](STATUS.md) lists precisely what
has and has not been proven.
