/**
 * Server configuration and secret handling.
 *
 * Secrets are read here and nowhere else. Nothing in this file is ever sent to
 * a client, and `publicConfig()` is the only shape the browser receives.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyticsConfig, appConfig, chainConfig, languages, proctoringConfig,
  runMode, uploadConfig,
} from '@edfirst/core';

const env = (key: string, fallback?: string): string | undefined => process.env[key] ?? fallback;
const num = (key: string, fallback: number): number => {
  const raw = Number(process.env[key]);
  return Number.isFinite(raw) ? raw : fallback;
};
const bool = (key: string, fallback: boolean): boolean => {
  const raw = process.env[key];
  return raw === undefined ? fallback : raw === '1' || raw.toLowerCase() === 'true';
};

/**
 * Anchored to the repository root rather than the working directory. Without
 * that, `npm run seed` (which npm runs from `apps/api/`) and a server started
 * from the repository root use two different directories, and the second comes
 * up with an empty database and no explanation.
 */
function repositoryRoot(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).workspaces) return dir;
    } catch { /* not a manifest — keep walking up */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

const dataDir = process.env.EDFIRST_DATA_DIR
  ? path.resolve(process.env.EDFIRST_DATA_DIR)
  : path.join(repositoryRoot(), '.edfirst-data');

/**
 * Demo secrets are generated on first run and kept in the local data directory,
 * so restarting the server does not sign everyone out. They are never committed
 * and never shipped: the repository contains no default secret.
 *
 * Connected mode refuses to start without real secrets rather than silently
 * signing tokens with a predictable key.
 */
function demoSecret(key: string): string {
  const file = path.join(dataDir, '.secrets.json');
  let store: Record<string, string> = {};
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    // First run: nothing generated yet.
  }
  if (store[key]) return store[key]!;

  store[key] = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // A read-only filesystem is survivable; sessions just end on restart.
  }
  return store[key]!;
}

function requiredSecret(key: string, label: string): string {
  const value = process.env[key];
  if (value && value.length >= 24) return value;
  if (runMode === 'connected') {
    throw new Error(`${label} must be set to at least 24 characters when EDFIRST_MODE=connected (${key}).`);
  }
  return value || demoSecret(key);
}

export const config = {
  mode: runMode,
  port: num('PORT', 4000),
  host: env('HOST', '0.0.0.0')!,
  publicApiUrl: env('EDFIRST_API_URL', `http://localhost:${num('PORT', 4000)}`)!,
  webUrl: env('EDFIRST_WEB_URL', 'http://localhost:3000')!,
  corsOrigins: (env('EDFIRST_CORS_ORIGINS', 'http://localhost:3000')!).split(',').map((s) => s.trim()).filter(Boolean),

  /** Local data directory for demo storage and the file-backed store. */
  dataDir,

  jwtSecret: requiredSecret('EDFIRST_JWT_SECRET', 'The session signing secret'),
  storageSigningSecret: requiredSecret('EDFIRST_STORAGE_SIGNING_SECRET', 'The object URL signing secret'),
  sessionTtlSec: num('EDFIRST_SESSION_TTL_SEC', 60 * 60 * 12),

  /** `postgres` in connected mode, `file` locally. */
  store: env('EDFIRST_STORE', runMode === 'connected' ? 'postgres' : 'file')!,
  bucket: env('EDFIRST_S3_BUCKET', '')!,

  /**
   * Signing region for the object store. Part of the S3 signature algorithm
   * rather than a deployment location: R2 accepts `auto`, MinIO ignores it,
   * and it only names a real region if you point this at a provider that has
   * them. `us-east-1` is the value every implementation accepts.
   */
  region: env('EDFIRST_S3_REGION', 'us-east-1')!,

  /**
   * S3-compatible object storage. Set an endpoint and the self-hosted bundle
   * stores objects there instead of on the local disk — which is what makes it
   * deployable to a host with no persistent volume.
   */
  s3Compatible: {
    endpoint: env('EDFIRST_S3_ENDPOINT', '')!,
    accessKeyId: env('EDFIRST_S3_ACCESS_KEY_ID', '')!,
    secretAccessKey: env('EDFIRST_S3_SECRET_ACCESS_KEY', '')!,
    forcePathStyle: bool('EDFIRST_S3_FORCE_PATH_STYLE', true),
  },

  postgres: {
    url: env('DATABASE_URL', env('EDFIRST_POSTGRES_URL', ''))!,
    /** Table names are configurable so one database can host several stages. */
    itemsTable: env('EDFIRST_PG_ITEMS_TABLE', 'edfirst_items')!,
    chunksTable: env('EDFIRST_PG_CHUNKS_TABLE', 'edfirst_chunks')!,
    poolSize: num('EDFIRST_PG_POOL_SIZE', 10),
    /**
     * Most hosted Postgres providers terminate plaintext connections, and
     * several present a certificate that does not chain to a public root. The
     * default verifies; set this only if your provider documents it.
     */
    rejectUnauthorized: bool('EDFIRST_PG_REJECT_UNAUTHORIZED', true),
  },

  gemini: {
    apiKey: env('EDFIRST_GEMINI_API_KEY', env('GEMINI_API_KEY', ''))!,
    textModel: env('EDFIRST_GEMINI_TEXT_MODEL', '')!,
    visionModel: env('EDFIRST_GEMINI_VISION_MODEL', '')!,
    embeddingModel: env('EDFIRST_GEMINI_EMBEDDING_MODEL', '')!,
    transcribeModel: env('EDFIRST_GEMINI_TRANSCRIBE_MODEL', '')!,
    maxOutputTokens: num('EDFIRST_GEMINI_MAX_TOKENS', 8192),
    /**
     * Deliberately separate from `EDFIRST_EMBEDDING_DIMENSIONS`, which sizes
     * the demo provider's hashed vectors at 256. This is a real embedding
     * model, and 768 is the largest size that stays inside pgvector's
     * 2,000-dimension index limit with room to spare.
     */
    embeddingDimensions: num('EDFIRST_GEMINI_EMBEDDING_DIMENSIONS', 768),
  },

  auth: {
    /**
     * `oidc` verifies any OpenID Connect issuer's tokens against its JWKS —
     * Clerk, Google, Auth0 — and is the default in connected mode. `local`
     * issues its own tokens and is a demo affordance only.
     */
    provider: env('EDFIRST_AUTH_PROVIDER', runMode === 'connected' ? 'oidc' : 'local')!,
    oidc: {
      /** e.g. https://your-app.clerk.accounts.dev or https://accounts.google.com */
      issuer: env('EDFIRST_OIDC_ISSUER', '')!,
      /**
       * Discovered from the issuer when blank. Set it only for an issuer that
       * does not publish `/.well-known/openid-configuration`.
       */
      jwksUri: env('EDFIRST_OIDC_JWKS_URI', '')!,
      /** The client id. Verified as the `aud` claim; blank skips that check. */
      audience: env('EDFIRST_OIDC_AUDIENCE', '')!,
      /** Claim holding the user's email. Standard OIDC is `email`. */
      emailClaim: env('EDFIRST_OIDC_EMAIL_CLAIM', 'email')!,
      nameClaim: env('EDFIRST_OIDC_NAME_CLAIM', 'name')!,
      /**
       * The issuer's *publishable* key, which the sign-in widget needs in the
       * browser. It is designed to be public — it identifies the application
       * to the issuer and authorises nothing — but it is still served from
       * `GET /config` rather than added as a second `NEXT_PUBLIC_` variable,
       * so the list of things baked into the bundle stays at one and the key
       * can be changed without a rebuild.
       */
      publishableKey: env('EDFIRST_CLERK_PUBLISHABLE_KEY', env('EDFIRST_OIDC_PUBLISHABLE_KEY', ''))!,
    },
    /** Address of the first account, which is granted the admin role. */
    bootstrapAdminEmail: env('EDFIRST_ADMIN_EMAIL', '')!,
  },

  chain: {
    ...chainConfig,
    /** Settlement key. Server-side only; never reaches a bundle. */
    settlementPrivateKey: env('EDFIRST_SETTLEMENT_PRIVATE_KEY', '')!,
  },

  /**
   * Processing runs in-process. It is inline in demo mode and queued behind
   * the job runner otherwise; there is no external orchestrator.
   */
  inlineProcessing: bool('EDFIRST_INLINE_PROCESSING', runMode === 'demo'),
  enableFaceSignals: proctoringConfig.enableVisionSignals,
  logLevel: env('EDFIRST_LOG_LEVEL', 'info')!,
} as const;

/** Everything the browser is allowed to know. No secrets, no model ids. */
export function publicConfig() {
  return {
    productName: appConfig.productName,
    tagline: appConfig.tagline,
    mode: config.mode,
    auth: {
      provider: config.auth.provider,
      publishableKey: config.auth.oidc.publishableKey,
    },
    languages: languages.map((l) => ({ code: l.code, label: l.label, nativeLabel: l.nativeLabel })),
    upload: {
      maxPdfBytes: uploadConfig.maxPdfBytes,
      maxVideoBytes: uploadConfig.maxVideoBytes,
      allowedPdfTypes: uploadConfig.allowedPdfTypes,
      allowedVideoTypes: uploadConfig.allowedVideoTypes,
    },
    analytics: {
      engagementBatchSize: analyticsConfig.eventBatchSize,
      engagementFlushMs: analyticsConfig.eventFlushMs,
    },
    proctoring: {
      platformPolicy: proctoringConfig.platformPolicy,
      retentionDays: proctoringConfig.retentionDays,
      policyVersion: proctoringConfig.policyVersion,
      frameIntervalMs: proctoringConfig.frameIntervalMs,
      segmentSeconds: proctoringConfig.segmentSeconds,
    },
    chain: {
      chainId: chainConfig.chainId,
      chainName: chainConfig.chainName,
      rpcUrl: chainConfig.rpcUrl,
      explorerUrl: chainConfig.explorerUrl,
      nativeCurrency: chainConfig.nativeCurrency,
      faucetUrl: chainConfig.faucetUrl,
      contractAddress: chainConfig.contractAddress,
      stakeTokenSymbol: chainConfig.stakeTokenSymbol,
      stakeTokenDecimals: chainConfig.stakeTokenDecimals,
      minStakeWei: chainConfig.minStakeWei,
      maxStakeWei: chainConfig.maxStakeWei,
      missedRefundBps: chainConfig.missedRefundBps,
      /** Staking is only offered once a contract address is configured. */
      enabled: config.mode === 'demo' || !!chainConfig.contractAddress,
    },
  };
}

export type PublicConfig = ReturnType<typeof publicConfig>;
