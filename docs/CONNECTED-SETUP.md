# Connected setup

Demo mode is the default and needs none of this. Connected mode replaces each
provider with a real service, one interface at a time.

The order below is deliberate: each step is independently verifiable, and the
application runs after every one of them. You can stop at any point and have a
working system with the remaining pieces still simulated — which is also how to
isolate a misconfiguration.

> **A rule that holds throughout.** Connected mode fails loudly. A missing
> configuration value is a startup error, and a failed service call is a 503
> naming the stage. It never silently falls back to demo generation, because a
> simulated answer presented as a live one is worse than an error.

---

## 0. Before anything

```bash
cp .env.example .env
```

Leave `EDFIRST_MODE=demo` for now. Turn it to `connected` at the end, once the
services it requires exist.

You need the AWS CLI configured for an account and region you can create
resources in, and Node 20 or newer.

```bash
aws sts get-caller-identity     # confirms credentials and account
```

---

## 1. Secrets

Connected mode refuses to start without these. Demo mode generates them and
keeps them in `EDFIRST_DATA_DIR/.secrets.json`, so a restart does not sign
everyone out; that convenience is deliberately unavailable in connected mode.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Run it twice, for `EDFIRST_JWT_SECRET` and `EDFIRST_STORAGE_SIGNING_SECRET`.
In a deployed environment read both from Secrets Manager rather than an
environment file — the SAM template already wires that path.

---

## 2. DynamoDB

One table. Keys and indexes are in [DATA-MODEL.md](DATA-MODEL.md).

```bash
aws dynamodb create-table \
  --table-name edfirst \
  --billing-mode PAY_PER_REQUEST \
  --attribute-definitions \
      AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
      AttributeName=gsi1pk,AttributeType=S AttributeName=gsi1sk,AttributeType=S \
      AttributeName=gsi2pk,AttributeType=S AttributeName=gsi2sk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --global-secondary-indexes \
      'IndexName=gsi1,KeySchema=[{AttributeName=gsi1pk,KeyType=HASH},{AttributeName=gsi1sk,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
      'IndexName=gsi2,KeySchema=[{AttributeName=gsi2pk,KeyType=HASH},{AttributeName=gsi2sk,KeyType=RANGE}],Projection={ProjectionType=ALL}'

aws dynamodb update-time-to-live --table-name edfirst \
  --time-to-live-specification 'Enabled=true,AttributeName=ttl'
```

```bash
EDFIRST_STORE=dynamodb
EDFIRST_TABLE_NAME=edfirst
AWS_REGION=us-east-1
```

Restart the API. It still runs in demo mode for generation — only storage has
moved. `npm run seed` now writes to DynamoDB, which is the quickest way to
confirm the credentials and the index definitions are right.

TTL is enabled as a backstop, not as the retention mechanism. DynamoDB deletes
expired items asynchronously and can lag by days, which is not a guarantee; the
retention job does the actual deleting. See
[PRIVACY-RETENTION.md](PRIVACY-RETENTION.md).

---

## 3. S3

```bash
aws s3api create-bucket --bucket edfirst-media-CHANGEME --region us-east-1
aws s3api put-public-access-block --bucket edfirst-media-CHANGEME \
  --public-access-block-configuration \
  'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true'
aws s3api put-bucket-encryption --bucket edfirst-media-CHANGEME \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
```

The browser uploads directly with a presigned URL, so CORS must allow `PUT`
from the web origin:

```bash
aws s3api put-bucket-cors --bucket edfirst-media-CHANGEME --cors-configuration '{
  "CORSRules": [{
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}'
```

```bash
EDFIRST_S3_BUCKET=edfirst-media-CHANGEME
```

The bucket stays private. Everything is reached through a short-lived presigned
URL scoped to one key and one content type; nothing is ever made public, and no
bucket policy grants anonymous read.

---

## 4. Cognito

```bash
aws cognito-idp create-user-pool --pool-name edfirst \
  --auto-verified-attributes email \
  --username-attributes email \
  --policies 'PasswordPolicy={MinimumLength=12,RequireUppercase=true,RequireLowercase=true,RequireNumbers=true}'

aws cognito-idp create-user-pool-client \
  --user-pool-id us-east-1_XXXXXXXXX \
  --client-name edfirst-web \
  --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH \
  --no-generate-secret
```

```bash
EDFIRST_AUTH_PROVIDER=cognito
EDFIRST_COGNITO_USER_POOL_ID=us-east-1_XXXXXXXXX
EDFIRST_COGNITO_CLIENT_ID=…
EDFIRST_COGNITO_REGION=us-east-1
EDFIRST_ADMIN_EMAIL=you@example.com
```

`EDFIRST_AUTH_PROVIDER=local` is refused in connected mode. Local auth is a demo
affordance and there is no configuration that turns it into a production one.

`EDFIRST_ADMIN_EMAIL` promotes the first account created with that address to
administrator. Sign up through the interface as yourself before anyone else
does.

Tokens are verified against the pool's JWKS. Role and profile stay in DynamoDB —
Cognito answers *who* someone is, the application decides *what they may do*,
and mixing those makes both harder to reason about.

---

## 5. Bedrock

**Model ids are configuration, never guesses in code.** Availability differs by
region and by account. Find what you can actually call:

```bash
aws bedrock list-foundation-models --region "$AWS_REGION" \
  --query 'modelSummaries[?outputModalities[0]==`TEXT`].[modelId,modelName]' \
  --output table
```

Request access for anything you intend to use in the Bedrock console under
**Model access**, then confirm the id answers before putting it in `.env`:

```bash
aws bedrock-runtime converse --region "$AWS_REGION" \
  --model-id 'PUT_THE_ID_HERE' \
  --messages '[{"role":"user","content":[{"text":"Reply with OK."}]}]'
```

```bash
EDFIRST_BEDROCK_TEXT_MODEL_ID=…       # verified above
EDFIRST_BEDROCK_VISION_MODEL_ID=…     # a model that accepts images
EDFIRST_BEDROCK_EMBEDDING_MODEL_ID=amazon.titan-embed-text-v2:0
EDFIRST_BEDROCK_MAX_TOKENS=4096
```

The text and vision ids ship blank on purpose. A plausible-looking default that
does not exist in your region produces a runtime failure at the worst moment;
an empty required value produces a startup error at the best one.

The embedding default is a real Titan model id. If it is unavailable to you, use
any embedding model from the listing above — the dimension is read from the
response, not assumed.

Generation goes through the **Converse** API, so switching model family is a
configuration change rather than a rewrite of the request shape.

---

## 6. OpenSearch

Any OpenSearch 2.x domain or Serverless collection with k-NN enabled.

```bash
EDFIRST_OPENSEARCH_NODE=https://search-xxxx.us-east-1.es.amazonaws.com
EDFIRST_OPENSEARCH_INDEX=edfirst-chunks
EDFIRST_OPENSEARCH_USERNAME=…
EDFIRST_OPENSEARCH_PASSWORD=…
EDFIRST_EMBEDDING_DIMENSIONS=1024     # must match your embedding model
```

The index is created on first use with a `knn_vector` field of that dimension,
plus the metadata the access filter needs — `lectureId`, `courseId`,
`visibility`, `ownerId`.

**The dimension must match the model.** Titan v2 defaults to 1024; the demo
provider uses 256. Changing embedding models means reindexing, because vectors
of different dimensions are not comparable. Delete the index and re-run
indexing for each lecture.

Filters are applied inside the query, before ranking, so a chunk the caller may
not read cannot displace one they can.

---

## 7. Transcribe and Textract

No resources to create; both are called on demand. They need IAM permission and
`s3:GetObject` on the media bucket.

Transcribe writes its output back to the bucket and the pipeline polls the job.
Textract's `AnalyzeDocument` runs with the `TABLES` feature, which is what makes
a table in a PDF a real table in the notes rather than a line of mangled text.

Nothing to set in `.env`. They activate with `EDFIRST_MODE=connected`.

---

## 8. Translate and Polly

```bash
EDFIRST_DEFAULT_LANGUAGE=en
EDFIRST_POLLY_VOICE_EN=Joanna
EDFIRST_POLLY_VOICE_HI=Kajal
```

Confirm the voices exist in your region and support the engine you want:

```bash
aws polly describe-voices --language-code hi-IN --query 'Voices[].[Id,SupportedEngines]' --output table
```

Translations are cached by **source version**, and audio by note version,
language and voice. Regenerating a note invalidates both without any
invalidation logic, because the old cache entry is no longer addressable.

The glossary in `packages/core/src/config.ts` pins terms that should not be
translated — a "quiz" stays a quiz.

---

## 9. Rekognition (optional)

```bash
EDFIRST_PROCTORING_VISION=true
```

Off by default, and it should stay off unless you have decided it is
appropriate. It adds server-side face-presence checks to proctoring frames.
Confirm the service terms apply to your use, and tell students at consent time —
the disclosure text is in `packages/core/src/config.ts` and must say what is
actually happening.

Without it, proctoring still works: signals come from the client (camera
availability, tab visibility, page focus) and are still only ever flags for a
human.

---

## 10. SNS

```bash
aws sns create-topic --name edfirst-notifications
EDFIRST_SNS_TOPIC_ARN=arn:aws:sns:us-east-1:…:edfirst-notifications
```

Used for streak reminders and processing notifications. Unset means in-app
notifications only, which is a complete experience — nothing depends on email.

---

## 11. The contract

Deploy `contracts/contracts/LearningCommitment.sol` to EDU Chain testnet:

```bash
cd contracts && npm install && npm test        # 29 tests
cp .env.example .env                           # deployer key, admin, settler
npm run deploy:testnet
```

```bash
EDFIRST_STAKING_CONTRACT_ADDRESS=0x…
EDFIRST_SETTLEMENT_PRIVATE_KEY=…   # the account holding SETTLER_ROLE
```

Network values are already in `.env.example` and were verified against the Open
Campus developer documentation: testnet chain id **656476**, RPC
`https://rpc.open-campus-codex.gelato.digital`. Test EDU comes from the faucet
linked there.

Two things worth getting right:

**The settlement key is server-side only.** It must never appear in a
`NEXT_PUBLIC_` variable or reach a browser bundle. In production read it from
Secrets Manager — `SettlementSecretArn` in the SAM template is that path.

**The settler and the admin should be different accounts.** The settler can only
release a stake back to the learner or to the configured forfeit destination; it
cannot move funds to itself, cannot change terms, and cannot grant itself
anything further. Keeping the admin key offline means a compromised settler is
containable.

Leaving `EDFIRST_STAKING_CONTRACT_ADDRESS` empty in connected mode hides staking
entirely rather than offering a feature that cannot work.

---

## 12. Turn it on

```bash
EDFIRST_MODE=connected
```

```bash
npm run build && npm start
curl -s localhost:4000/health | jq
```

Expect `"mode": "connected"` and the providers you configured. Then check each
one from the interface:

| Check | Confirms |
|---|---|
| Sign up and sign in | Cognito |
| Upload a small PDF | S3 presigning and CORS |
| Watch processing finish | Textract, Bedrock |
| Ask the tutor something in the PDF | OpenSearch, embeddings, citations |
| Ask something the PDF does not cover | It should decline, not improvise |
| Switch a note to Hindi | Translate, then the cache on a second view |
| Play a note aloud | Polly |
| Take a quiz | Server-side grading |
| Create a commitment | Wallet, contract, explorer link |

The sixth row is the one people skip. A tutor that answers everything is not
working; it is guessing.

Nothing in the interface should show a **Simulated** badge in connected mode. If
something does, that provider is still falling back — check `/health` and the
startup log, which names every provider it resolved.
