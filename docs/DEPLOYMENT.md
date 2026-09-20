# Deployment

Three pieces, deployable independently: the contract, the backend stack, and the
web client. Do them in that order — the backend wants the contract address, and
the web client wants the API URL.

Prerequisites: AWS CLI configured, SAM CLI, Node 20+, and
[CONNECTED-SETUP.md](CONNECTED-SETUP.md) completed for Cognito, OpenSearch and
your Bedrock model ids. Those three are inputs to the stack, not outputs of it.

---

## 1. The contract

```bash
cd contracts
npm install
npm test                    # 29 tests. Deploying without running them is a choice.
cp .env.example .env
```

Fill in:

```bash
EDFIRST_DEPLOYER_PRIVATE_KEY=…    # needs test EDU for gas
EDFIRST_ADMIN_ADDRESS=…           # DEFAULT_ADMIN_ROLE + TREASURER_ROLE
EDFIRST_SETTLER_ADDRESS=…         # SETTLER_ROLE — the backend's account
EDFIRST_FORFEIT_DESTINATION=…     # blank uses the contract treasury
EDFIRST_RECLAIM_GRACE_SECONDS=604800
```

```bash
npm run deploy:testnet
```

The address it prints goes into the backend's `EDFIRST_STAKING_CONTRACT_ADDRESS`.

### Roles, and why they are separate

| Role | Held by | Can |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | A key you keep offline | Grant roles, pause, set the forfeit destination |
| `SETTLER_ROLE` | The backend | Settle a commitment against its frozen terms hash |
| `TREASURER_ROLE` | Operations | Fund and withdraw the reward pool |

The settler cannot move a stake to itself. It can only release to the learner or
to the configured forfeit destination, and only once per commitment, and only
against terms whose hash matches what was escrowed. That is the whole blast
radius of a compromised backend key — which is the reason the split exists.

Keep the admin key offline. It is needed to rotate a settler, and that is
exactly when you do not want it to have been sitting on the same server.

### Fund the reward pool before promising rewards

```bash
npm run fund:pool -- --amount 10
```

Bonus rewards are capped at the pool balance at settlement time. A commitment
that would pay more than the pool holds pays what the pool holds, and the
interface shows the available bonus rather than an aspirational one. Nothing
promises what the contract cannot fund.

### The recovery path

If the backend stops settling — an outage, a lost key, a decommissioned service
— the learner calls `reclaim()` after the deadline plus the grace period and
takes their entire stake back. It works while the contract is paused, on
purpose: pausing must not be able to trap someone's money.

Verify this before you tell anyone their funds are safe:

```bash
npx hardhat test --grep "reclaim"
```

Verification being unavailable returns money to learners. It never forfeits it.

---

## 2. The backend stack

```bash
npm run build          # from the repository root; SAM packages dist/
cd infra
sam build
sam deploy --guided
```

Parameters the template asks for:

| Parameter | Value |
|---|---|
| `Stage` | `dev`, `staging`, `prod` |
| `CognitoUserPoolId` / `CognitoClientId` | From connected setup |
| `OpenSearchEndpoint` | Domain or collection endpoint |
| `BedrockTextModelId` | **Verified in your region.** No default. |
| `BedrockVisionModelId` | A model that accepts images |
| `BedrockEmbeddingModelId` | e.g. `amazon.titan-embed-text-v2:0` |
| `WebOrigin` | The web client's URL, for CORS |
| `StakingContractAddress` | From step 1, or blank to disable staking |
| `ChainRpcUrl` / `ChainId` | `https://rpc.open-campus-codex.gelato.digital` / `656476` |
| `ProctoringRetentionDays` | `30` unless your policy says otherwise |
| `SettlementSecretArn` | A Secrets Manager ARN, or blank |

There is no default model id. A plausible-looking one that does not exist in
your region fails at runtime on a learner's upload; a required parameter fails
at deploy time, in front of you.

### What the stack creates

| | |
|---|---|
| `ApiFunction` | The whole Express app behind HTTP API, `/{proxy+}` |
| `ProcessingFunction` | One stage per invocation, driven by Step Functions |
| `UploadEventFunction` | S3 `ObjectCreated` → starts the state machine |
| `ProcessingStateMachine` | The pipeline in `processing.asl.json` |
| `AnalyticsFunction` | Every 30 minutes: heatmaps, fail rates, clusters |
| `RetentionFunction` | Hourly: deletes proctoring media past retention |
| `RemindersFunction` | Every 30 minutes: streak reminders in each local evening |
| `Table`, `Bucket` | `Retain` on delete — a stack teardown does not take the data |
| `ContentDistribution` | CloudFront over the private bucket |
| Alarms | Failed processing, API 5xx → SNS |

The API function has a 29-second timeout, one second inside the API Gateway
limit, so a slow request produces a real error rather than a gateway timeout
with no log line.

Long work is not in the request path at all. Uploads go browser→S3 directly, and
processing runs in the state machine, so neither is bounded by a request
timeout. The reminders function runs half-hourly rather than nightly because
"evening" is in each learner's own timezone and there is no single hour that
serves everyone.

The state machine is the reason stage-level retry is real: each stage is its own
task with its own retry policy, and each persists its own output. `AnalyzeVisuals`
catches to the next stage instead of failing the execution — figures are a bonus,
and a lecture whose charts could not be read still produces notes and a quiz, and
says so.

### Secrets

Put the settlement key in Secrets Manager, not in an environment variable:

```bash
aws secretsmanager create-secret --name edfirst/prod/settlement \
  --secret-string '{"privateKey":"0x…"}'
```

Pass the ARN as `SettlementSecretArn`. The template grants
`secretsmanager:GetSecretValue` on that one secret and nothing else, and only
when the parameter is non-empty.

### Verify

```bash
curl -s "$(aws cloudformation describe-stacks --stack-name edfirst \
  --query 'Stacks[0].Outputs[?OutputKey==`ApiUrl`].OutputValue' --output text)/health" | jq
```

`"mode": "connected"` and the providers you configured. A provider reporting
`demo` here means it fell back; the startup log names every provider it
resolved and why.

---

## 3. The web client

Amplify Hosting, from the repository:

```
Build command:      npm run build -w @edfirst/web
Output directory:   apps/web/.next
Base directory:     /
```

Environment variables:

```bash
NEXT_PUBLIC_API_URL=https://…execute-api.…amazonaws.com
```

That is the **only** variable the client needs. Everything else it knows comes
from `GET /config` at runtime, which means model ids, chain settings and policy
can change without rebuilding, and — the part that matters — no credential can
end up in a bundle by being added to the wrong file.

`NEXT_PUBLIC_` is a publishing mechanism. Anything with that prefix is in the
JavaScript every visitor downloads. Nothing else in this application has the
prefix, and nothing else should acquire it.

Then set `WebOrigin` on the stack to the Amplify URL and redeploy, so CORS
allows it.

Self-hosting works identically: `npm run build -w @edfirst/web` and
`next start`, or the standalone output in a container.

### What must never be in the bundle

- Quiz answer keys. Stripped at every read path by `redactQuiz()`, tested.
- AWS credentials. The client never calls AWS; it calls the API.
- The settlement key. Server-side only; in production, Secrets Manager.
- The JWT and storage signing secrets.

Worth checking after a build, because it is cheap and the failure is expensive:

```bash
grep -rlE "correctOptionId|AKIA|PRIVATE_KEY" apps/web/.next/static/ || echo "clean"
```

---

## Operations

**Logs.** Structured JSON with `requestId` and, where relevant, `jobId` and
`lectureId`. A field list blocks content, answers, tokens, email addresses and
recording keys by construction — redaction is not a reviewer's job.

```bash
aws logs tail /aws/lambda/edfirst-prod-api --follow --format short
```

**A failed lecture.** The administrator's processing screen lists jobs by stage
with the reason and whether a retry could help, and retries one stage. The same
is available at `POST /v1/uploads/:lectureId/retry`.

**Dead letters.** Processing failures land in the DLQ and raise
`FailedProcessingAlarm` to SNS. They are inspectable and replayable; the job
record carries enough state to resume rather than restart.

**Alarms.** `FailedProcessingAlarm` and `ApiErrorAlarm`, both to the SNS topic.
Subscribe an address you read.

**Rollback.** `sam deploy` rolls back a failed change set. `Table` and `Bucket`
carry `Retain` on both delete and replace, so a stack failure or teardown cannot
take the data with it.

**Cost.** Everything is on-demand: DynamoDB PAY_PER_REQUEST, Lambda, Bedrock per
token, Transcribe and Textract per unit processed. OpenSearch is the exception —
a provisioned domain bills continuously whether or not anyone asks a question,
and Serverless is usually the better choice below a steady load.

The three levers that actually move the bill: stage-level retry (a retried quiz
does not re-transcribe), cached translations and audio keyed by source version,
and aggregates computed on a schedule rather than per page load.
