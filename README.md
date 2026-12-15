# EdFirst

[![CI](https://github.com/kamboj-sajan/Edfirst/actions/workflows/ci.yml/badge.svg)](https://github.com/kamboj-sajan/Edfirst/actions/workflows/ci.yml)

**Learn smarter. Stay accountable.**

Built by **Sajan Kamboj**.

EdFirst turns lecture videos and PDFs into a study workspace: an outline derived
from the material's own structure, notes that link back to the page or timestamp
they came from, quizzes whose answers are computed from the source, and a tutor
that answers only from material you have access to — or says it cannot. On top
of that sits optional accountability: a learning commitment escrowed by a
contract on an EDU Chain test network, settled from evidence the server
recorded rather than from an honour system.

```
upload → outline → notes → ask → quiz (optionally proctored) → progress → settle
                                                                    ↘ instructor analytics
```

---

## Demo

![EdFirst walkthrough: a student opens a lecture, checks a note against the PDF, asks the tutor and starts a quiz; an instructor reviews analytics and a flagged attempt](docs/demo/edfirst-demo.gif)

A one-minute walkthrough recorded from the running app in demo mode
([full-resolution MP4](docs/demo/edfirst-demo.mp4)). Nothing in it is mocked:
the notes, tutor answers and charts are what the seeded stack produced, and the
captions only name each step. `npm run demo:record` re-records it.

| Student dashboard | Notes linked to the page they came from |
|---|---|
| ![Student dashboard with points, streak, quiz average and an active commitment](docs/demo/screenshots/02-dashboard.png) | ![Lecture workspace: the PDF on the left, generated notes and a table on the right, each section with a page chip](docs/demo/screenshots/03-lecture-notes.png) |
| **A tutor that cites its sources** | **A quiz with no answer key in the browser** |
| ![Tutor answer about the median, with source chips under it](docs/demo/screenshots/04-tutor.png) | ![Practice quiz question with four options](docs/demo/screenshots/05-quiz.png) |
| **Learning commitments (simulated chain)** | **Instructor analytics from recorded activity** |
| ![Commitments screen explaining settlement, with an active simulated stake](docs/demo/screenshots/06-commitments.png) | ![Heatmap of where students revisit the video, and questions ranked by fail rate](docs/demo/screenshots/07-analytics.png) |
| **Integrity review: flags go to a person** | **Landing page** |
| ![A flagged attempt awaiting human review, with its signals listed](docs/demo/screenshots/08-integrity-review.png) | ![EdFirst landing page](docs/demo/screenshots/01-landing.png) |

---

## Run it in two minutes

No cloud account, no credentials, no configuration.

```bash
npm install          # workspaces: core, providers, api, web
npm run seed         # builds everything, then processes the sample course for real
npm run dev          # API on :4000, web on :3000
```

Open <http://localhost:3000> and choose **Explore the demo**, or sign in as:

| Account | Role | What it shows |
|---|---|---|
| `student@edfirst.demo` | Student | Progress, a live commitment, a five-day streak |
| `instructor@edfirst.demo` | Instructor | Analytics, insights, a flagged attempt to review |
| `admin@edfirst.demo` | Administrator | Processing jobs and platform settings |

Password for all three: `LearnSmarter2026`.

The seed does not insert pre-baked notes. It uploads the sample assets and runs
the **real pipeline** over them, so what you see is what the code produces.

### Demo mode is labelled, everywhere

Demo mode generates notes, quizzes and tutor answers locally and
deterministically from the actual lecture text, and simulates the chain. Every
such result carries a **Simulated** badge, and a simulated transaction is never
given an explorer link. Where demo mode genuinely cannot do something — speech
recognition, for instance — it reports the gap rather than inventing output.

---

## Repository layout

```
packages/core              domain model, validation, and all the consequential logic
  src/domain/                grading, points, streaks, completion, settlement,
                             retrieval, heatmaps, confusion clustering, access
  src/providers/             the interfaces every integration is reached through
packages/providers-demo    deterministic local providers (no credentials)
packages/providers-selfhost  Postgres + pgvector, Gemini, S3-compatible
                           objects, ffmpeg, pdfjs, EDU Chain via viem
apps/api                   Express app; one process, local or in a container
  src/repos/                 single-table store: file-backed and Postgres
  src/services/              pipeline, tutor, goals, proctoring, analytics
  src/routes/                the HTTP surface
apps/web                   Next.js client (App Router, Tailwind, TanStack Query)
contracts                  LearningCommitment.sol and its Hardhat tests
seed/assets                the original sample course this repository generates
docs                       architecture, data model, API, deployment, privacy
scripts                    asset generation and local orchestration
```

---

## The parts worth looking at

**Source-grounded answers.** Retrieval applies the caller's entitlements
*before* ranking, so a chunk they may not read cannot even displace one they
can. Citations are validated against the chunks actually retrieved, so a
reference the model invents is dropped rather than shown. Ask about something
the material does not cover and you get told so.

**Checkable quiz answers.** Questions built from a table or a chart have answers
computed from the data, so they can be verified against the source on screen.
Malformed, ambiguous and duplicate questions are rejected before publishing.

**Completion means evidence.** Opening a page never counts. Completion is
demonstrated coverage plus a qualifying quiz score, recorded server-side — which
matters, because that is what a stake settles against.

**Idempotent by construction.** Points, progress and settlement are written
under deterministic keys with conditional writes, so retries, double-clicks and
replayed jobs cannot award or settle twice.

**Proctoring that knows its place.** Nothing is recorded before consent; the
disclosure is stored verbatim; signals flag an attempt for a human and never
change a score; recordings are deleted on a documented schedule. A flagged but
unreviewed attempt **blocks** settlement rather than silently releasing or
forfeiting a stake.

**Two views of the same problem.** The heatmap shows where students go back; the
fail-rate ranking shows where they get it wrong; the insights screen shows what
they ask. All three are computed from recorded activity, never placeholders.

---

## Commands

```bash
npm run dev            # API and web together
npm run build          # build every workspace
npm test               # core domain tests + API integration tests
npm run test:e2e       # browser pass over the core journey
npm run demo:record    # re-record docs/demo against a running stack (Playwright + ffmpeg)
npm run seed           # (re)seed the demo course
npm run jobs -w @edfirst/api   # run the scheduled jobs once

cd contracts && npm install && npm test     # 29 contract tests
```

---

## Going to connected mode

Demo mode is the default so the product runs anywhere. Connected mode uses real
services and **fails loudly** when one is not configured, rather than pretending
it worked.

1. `cp .env.example .env`, set `EDFIRST_MODE=connected`.
2. Follow **[docs/SELFHOST-SETUP.md](docs/SELFHOST-SETUP.md)** — a Postgres
   database with pgvector, a Gemini API key, an OIDC issuer, and optionally an
   S3-compatible bucket. Two credentials is the whole requirement.
3. Deploy the contract: **[contracts/](contracts/)**, then set
   `EDFIRST_STAKING_CONTRACT_ADDRESS`.
4. Deploy it: **[docs/DEPLOY-VERCEL-RENDER.md](docs/DEPLOY-VERCEL-RENDER.md)**.

---

## Documentation

| | |
|---|---|
| [Architecture and data flow](docs/ARCHITECTURE.md) | How a lecture becomes a study session, and where each decision lives |
| [Data model](docs/DATA-MODEL.md) | Every entity, its keys, its indexes, and the access patterns they serve |
| [API reference](docs/API.md) | Every endpoint, what it validates, and who may call it |
| [Self-hosted setup](docs/SELFHOST-SETUP.md) | Standing up the real services |
| [Deployment](docs/DEPLOY-VERCEL-RENDER.md) | Vercel + Render, web hosting, contract deployment |
| [Privacy and retention](docs/PRIVACY-RETENTION.md) | Proctoring recordings and engagement data: what is kept, for how long, and who can see it |
| [Demo walkthrough](docs/DEMO-WALKTHROUGH.md) | A scripted five-minute tour |
| [Status: what works, what does not](docs/STATUS.md) | A truthful feature and limitation list |

---

## Sample course

The course in `seed/assets` is original material written for this project and
generated by `scripts/generate_seed_assets.py`.

---

## Author

**Sajan Kamboj** — design, architecture and implementation.
