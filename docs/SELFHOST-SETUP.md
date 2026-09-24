# Self-hosted setup

The low-cost way to run EdFirst for real: **one Postgres database, one Gemini
API key, one Node process.** No always-on billed service, no cloud account, and
nothing to provision beyond a database and a key.

This is what `EDFIRST_MODE=connected` runs. Demo mode needs none of it.

| | Runs on |
|---|---|
| Document store | Postgres |
| Retrieval | pgvector, same database |
| Generation, vision | Gemini API |
| Embeddings | Gemini |
| Transcription | Caption track, else Gemini |
| PDF extraction | pdfjs, in process |
| Object storage | Local disk, or any S3-compatible store |
| Auth | Any OIDC issuer — Clerk, Google, Auth0 |
| Compute | One Node process |
| Credentials to obtain | 2 |

To deploy it, see [DEPLOY-VERCEL-RENDER.md](DEPLOY-VERCEL-RENDER.md).

---

## 1. A database

Any Postgres 14 or newer with the `pgvector` extension available. Hosted
options with a free tier that scales to zero: **Neon**, Supabase, Railway. Or
run one locally:

```bash
docker compose up -d
export DATABASE_URL='postgresql://edfirst:edfirst@localhost:5432/edfirst?sslmode=disable'
```

For a hosted database, take the connection string from the provider's console:

```bash
DATABASE_URL='postgresql://user:password@host/edfirst?sslmode=require'
```

TLS is verified by default. Neon and the other hosted providers present a
certificate that chains to a public root, so this needs no flag. If you use
Neon's pooled `-pooler` endpoint you are on PgBouncer in transaction mode,
which is fine here — every query this application issues is a single
parameterised statement.

**No migration step.** Both tables are created on first use and the statements
are idempotent, so a fresh database is one connection string away from working.
`docs/DATA-MODEL.md` still describes the layout: the single-table design is
unchanged, with the key and index attributes projected into real columns and
the item itself in `jsonb`.

## 2. A Gemini API key

From [Google AI Studio](https://aistudio.google.com/apikey). The free tier
needs no billing account.

```bash
EDFIRST_GEMINI_API_KEY=…
```

> **Read this before uploading anyone else's work.** On the **free** tier
> Google uses submitted content to improve its products, and human reviewers
> may read API input and output. Linking a billing account moves you to the
> paid tier, where prompts and responses are excluded from product
> improvement. For a demo this is usually fine. For real lecture uploads and
> real student questions it is a decision to make deliberately — and it
> interacts with what [PRIVACY-RETENTION.md](PRIVACY-RETENTION.md) promises
> learners.

### Model ids, and why there is a fallback list

Model ids ship with defaults, and they are checked values rather than
plausible guesses. But free-tier *capacity* is per-model and genuinely
unreliable. Measured against a live key in a single sitting:

| Model | Result |
|---|---|
| `gemini-3.6-flash` | answered in ~3s |
| `gemini-3.5-flash-lite` | answered in ~14s |
| `gemini-3.7-flash` | answered, in ~120s |
| `gemini-3.8-flash` | `503 UNAVAILABLE`, continuously |
| `gemini-3.5-flash` | `503 UNAVAILABLE` |
| `gemini-2.5-flash`, `gemini-2.5-pro` | `404 NOT_FOUND` |

A single hardcoded model therefore means the product is down whenever that one
model is busy. The client tries a short list in order, retries the transient
failures on each, and uses the first that answers. **Leave
`EDFIRST_GEMINI_TEXT_MODEL` blank** to keep that behaviour; setting it pins one
model and disables the fallback.

The result's origin names whichever model actually answered, so a fallback
never hides its own substitution — you will see `gemini-3.5-flash-lite` on a
note if that is what produced it.

```bash
# EDFIRST_GEMINI_TEXT_MODEL=            # blank = the fallback list
# EDFIRST_GEMINI_EMBEDDING_MODEL=gemini-embedding-2
# EDFIRST_GEMINI_TRANSCRIBE_MODEL=gemini-3.5-transcribe
```

The text model also reads images, so it serves the vision stage too — there is
no separate vision model to configure.

**Expect slow generation on the free tier.** Processing a lecture makes several
of these calls in sequence, and a few seconds each adds up. That is the cost of
free capacity, not a fault in the pipeline.

### The embedding width

```bash
EDFIRST_GEMINI_EMBEDDING_DIMENSIONS=768
```

Leave it unless you have a reason. It must stay at or below **2000**: pgvector
stores wider vectors happily but its HNSW and IVFFlat indexes do not support
them, so a 3072-wide column — the model's own default — works perfectly on a
small table and then cannot be indexed, and retrieval silently degrades to a
sequential scan as the corpus grows. The startup check refuses a value above
the limit rather than letting you find out later.

Changing this later means reindexing every lecture. Vectors of different widths
are not comparable.

## 3. Authentication

Any OpenID Connect issuer. Only verification happens in this service; sign-up,
sign-in, password reset and social connections are the issuer's job.

```bash
EDFIRST_AUTH_PROVIDER=oidc
EDFIRST_OIDC_ISSUER=https://your-app.clerk.accounts.dev
EDFIRST_CLERK_PUBLISHABLE_KEY=pk_test_…
EDFIRST_ADMIN_EMAIL=you@example.com
```

Both values come from the Clerk dashboard: the issuer is the **Frontend API
URL**, the key is the **Publishable Key**.

> **Leave `EDFIRST_OIDC_AUDIENCE` empty for Clerk.** Clerk's default session
> token carries no `aud` claim, so configuring an audience rejects every token
> — and because a rejected token is simply a 401, that presents as the sign-in
> button doing nothing at all. The server now logs `oidc token rejected` with
> the reason, which is the first place to look if sign-in stops working. Set an
> audience only if you have built a JWT template that emits one.

The publishable key is public and authorises nothing, but it still reaches the
browser through `GET /config` rather than as a second `NEXT_PUBLIC_` variable,
so exactly one setting is baked into the bundle and the issuer can change
without a rebuild.

### What the browser does

The client mounts Clerk's own sign-in and sign-up widgets when the server
reports `provider: 'oidc'`, and falls back to the built-in email/password
screens in demo mode — so `npm run seed && npm run dev` still works with no
accounts anywhere. On every API call it asks Clerk for a fresh session token
and sends it as a bearer token. Clerk's tokens are short-lived, so the client
reads one per request rather than storing it; a cached copy goes stale within
minutes and every call starts failing with a 401 that looks like a broken
session.

### First sign-in

There is no sign-up route for the application to hang a profile off, so the
first time someone arrives with a valid token the API creates their profile
then and there, applying `EDFIRST_ADMIN_EMAIL`. **Sign in as yourself before
anyone else does** — that is what makes you the administrator.

**Clerk** gives you Google sign-in as a social connection, so "Clerk" and
"Google sign-in" are the same setup. To use **Google directly** instead, set
the issuer to `https://accounts.google.com` and the audience to your OAuth
client id.

The JWKS URI is discovered from the issuer rather than constructed, because the
path is not the same everywhere — Google serves its keys from a different host
than its issuer identifier.

Role and profile stay in Postgres. The issuer answers *who* someone is; the
application decides *what they may do*. A role is never read from a token
claim, because an issuer's custom claims can be shaped by whoever administers
the issuer.

`EDFIRST_ADMIN_EMAIL` promotes the first account with that address to
administrator. Sign in as yourself before anyone else does.

## 4. Object storage

Two options. Pick the second unless you are running on your own server.

### Local disk (default)

```bash
EDFIRST_DATA_DIR=/var/lib/edfirst
```

Uploads land on the filesystem, reached through genuinely signed URLs — the
same scheme shape as an S3 presigned URL, with an HMAC over the key and expiry.

**This must be a persistent volume, not a container layer.** Most free hosting
tiers do not have one: the filesystem is wiped on every deploy, so uploaded
lectures would disappear while their database rows remained, and the source
panel would report a missing object.

### S3-compatible (Cloudflare R2, MinIO, Backblaze)

Setting an endpoint switches to object storage and makes the app **stateless**,
which is what lets it deploy to a host with no volume. R2's free tier covers
this comfortably and charges nothing for egress.

```bash
EDFIRST_S3_BUCKET=edfirst-media
EDFIRST_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
EDFIRST_S3_ACCESS_KEY_ID=…
EDFIRST_S3_SECRET_ACCESS_KEY=…
```

Presigning is part of the S3 protocol rather than of AWS, so the browser upload
path is unchanged — the client still gets a URL scoped to one key, one content
type and a short expiry, and no credential reaches it. Keep the bucket private;
nothing needs public read.

## 4b. Proctoring

Recording, consent, retention and review all work in this bundle. **Server-side
face detection does not**, and the bundle refuses to start rather than pretend:

```bash
EDFIRST_PROCTORING_VISION=false      # the only supported value here
```

Set it to `true` and startup fails with an explanation. That is deliberate. The
stand-in detector reports "one face, zero confidence" for every frame, so
enabling it would produce no signals at all while an institution believed faces
were being monitored — and the student was told at consent time that they were.
A supervision feature that silently supervises nobody is worse than one that is
plainly switched off.

Sending the frames to Gemini is **not** offered as the easy alternative. On the
free tier Google uses submitted content to improve its products and human
reviewers may read API input; student webcam capture is not something to hand
over on a default. Server-side face detection would need a detector running on
the student's own device, so that webcam frames never leave it.

### Live observation (optional)

```bash
EDFIRST_PROCTORING_LIVE=true
EDFIRST_PROCTORING_POLICY_VERSION=2026-01-v2   # bump it — see below
```

An instructor can watch a **qualifying** attempt while it runs, one capture
interval (15s by default) behind live, and is notified in-app when such an
attempt starts. Practice attempts stay quiet: an instructor who learns to
ignore a notification is worse than one who never got it.

Three deliberate choices:

- **The notification carries a link, not access.** It points at an
  authenticated instructor page, and signing in does the authorisation. An
  emailed URL that granted access by itself would outlive the message —
  forwarded, archived, synced to phones — and would bypass the course
  entitlement check entirely.
- **It is labelled as delayed, not live**, on the screen itself. An instructor
  who thinks they are watching in real time will read a twenty-second-old
  still as the present moment.
- **Nothing extra is captured.** It reads the frames and segments the session
  already uploads for later review, so enabling it adds no new recording and
  no new retention.

**Bump the policy version when you enable this.** The disclosure gains a
sentence saying instructors may watch in progress, and consent already
recorded was given against text that did not say that.

What still works, and is what the product actually relies on:

| | |
|---|---|
| Consent, with the disclosure text | Yes |
| Screen and camera recording, stored | Yes — to `EDFIRST_DATA_DIR` or your object store |
| Client-side signals: camera lost, permission revoked, tab switches, focus | Yes |
| Flagging for a human reviewer | Yes |
| Instructor review screen | Yes |
| Retention deletion of media | Yes — the hourly job deletes the objects and clears the stored keys |
| Server-side face presence | **No** |

Two invariants hold here regardless of bundle. Automated signals only ever flag
for a human; they never change a score. And proctoring media is excluded from
tutor context and analytics by never being indexed, not by being filtered out
later — nothing in the retrieval path ever sees it.

## 5. Turn it on

```bash
EDFIRST_MODE=connected
EDFIRST_STORE=postgres
EDFIRST_JWT_SECRET=…             # at least 24 characters
EDFIRST_STORAGE_SIGNING_SECRET=… # at least 24 characters
```

Generate the two secrets:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Then:

```bash
npm install
npm run build
npm start
curl -s localhost:4000/health | jq
```

Expect `"mode": "connected"`. Nothing in the interface should show a
**Simulated** badge except audio playback and proctoring face signals, which
have no free self-hosted implementation in this bundle and stay honestly
labelled rather than being quietly dropped.

### Check each piece

| Check | Confirms |
|---|---|
| Sign in | Your OIDC issuer |
| Upload a small PDF | Local storage and signed URLs |
| Watch processing finish | pdfjs extraction, Gemini generation |
| Ask the tutor something in the PDF | Gemini embeddings, pgvector, citations |
| Ask something the PDF does not cover | It should decline, not improvise |
| Take a quiz | Server-side grading |

The fifth row is the one people skip. A tutor that answers everything is not
working; it is guessing.

---

## Deploying it

The application is **two processes** from one repository: the API (Express) and
the web client (Next.js). Every platform below runs them as two services.

With R2 for objects and a hosted Postgres, nothing is stored on the instance —
both services are stateless, so anything that runs Node works: Render, Railway,
Fly, a VPS.

### The two services

| | API | Web |
|---|---|---|
| Build | `npm install && npm run build` | `npm install && npm run build` |
| Start | `node apps/api/dist/server.js` | `npm run start -w @edfirst/web` |
| Port | `$PORT` (defaults to 4000) | `$PORT` (defaults to 3000) |
| Needs | every variable from step 5 | only `NEXT_PUBLIC_API_URL` |

Both respect an injected `$PORT`, which is how these platforms assign one.

### Order of operations

1. Deploy the **API** first and note its public URL.
2. Deploy the **web** service with `NEXT_PUBLIC_API_URL` set to that URL.
3. Go back and set the API's `EDFIRST_CORS_ORIGINS` and `EDFIRST_WEB_URL` to
   the web service's URL, and `EDFIRST_API_URL` to its own. Redeploy the API.

Step 3 is not optional and is the usual first failure: without it the browser
gets a CORS rejection on every call and the interface looks broken while both
services are healthy.

`NEXT_PUBLIC_API_URL` is the only variable the client takes. Anything with that
prefix is in the JavaScript every visitor downloads, so nothing else in this
application has it and nothing else should acquire it.

### What this avoids

One API process means one deployment artifact, no external orchestrator
definition to keep in step with the pipeline code, no gateway timeout sitting
in the request path, and a rate limiter whose counts are the real counts rather
than per-instance limits that multiply as the service scales out. Processing
runs in the same process; set `EDFIRST_INLINE_PROCESSING=1`.

### What it costs you

One process means processing competes with request serving for CPU, and a long
PDF ties up a worker. That is a real ceiling, and it is the trade for a
deployment that needs two credentials instead of eight. When it starts to bite,
the next step is a second process running the same image as a worker, not a
rewrite.

On a free tier that sleeps when idle, the first request after a sleep is slow
and a lecture that was mid-processing when the instance slept resumes from its
last completed stage — the pipeline stores each stage's output, so nothing is
redone from scratch.

**Video needs `ffmpeg`** on the PATH for frame extraction. Without it a video
lecture stays *partially ready* and says why, rather than failing silently. On
a platform that builds from a Dockerfile, install it there; on a buildpack
platform, check whether the runtime image includes it.

---

## Running the tests against a real database

The store's contract tests are skipped unless you point them at a database:

```bash
docker compose up -d
EDFIRST_TEST_DATABASE_URL='postgresql://edfirst:edfirst@localhost:5432/edfirst?sslmode=disable' \
  node --test apps/api/dist/__tests__/postgresStore.test.js
```

The full API integration suite can run against Postgres too, which is the
fastest way to confirm a database is configured correctly:

```bash
EDFIRST_STORE=postgres EDFIRST_PG_ITEMS_TABLE=edfirst_itest \
DATABASE_URL='postgresql://edfirst:edfirst@localhost:5432/edfirst?sslmode=disable' \
  node --test apps/api/dist/__tests__/integration.test.js
```

And the seed runs the real pipeline into Postgres without any API key, because
demo-mode generation and Postgres storage are independent choices:

```bash
EDFIRST_MODE=demo EDFIRST_STORE=postgres DATABASE_URL='…' npm run seed
```
