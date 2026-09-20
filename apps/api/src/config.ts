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
  analyticsConfig, appConfig, chainConfig, languages, modelConfig, proctoringConfig,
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

const dataDir = path.resolve(env('EDFIRST_DATA_DIR', '.edfirst-data')!);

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

  /** `dynamodb` in connected mode, `file` locally. */
  store: env('EDFIRST_STORE', runMode === 'connected' ? 'dynamodb' : 'file')!,
  tableName: env('EDFIRST_TABLE_NAME', 'edfirst')!,
  region: env('AWS_REGION', 'us-east-1')!,
  bucket: env('EDFIRST_S3_BUCKET', '')!,

  auth: {
    /** `cognito` verifies real Cognito tokens; `local` issues its own. */
    provider: env('EDFIRST_AUTH_PROVIDER', runMode === 'connected' ? 'cognito' : 'local')!,
    cognitoUserPoolId: env('EDFIRST_COGNITO_USER_POOL_ID', '')!,
    cognitoClientId: env('EDFIRST_COGNITO_CLIENT_ID', '')!,
    cognitoRegion: env('EDFIRST_COGNITO_REGION', env('AWS_REGION', 'us-east-1'))!,
    /** Address of the first account, which is granted the admin role. */
    bootstrapAdminEmail: env('EDFIRST_ADMIN_EMAIL', '')!,
  },

  openSearch: {
    node: env('EDFIRST_OPENSEARCH_NODE', '')!,
    index: env('EDFIRST_OPENSEARCH_INDEX', 'edfirst-chunks')!,
    username: env('EDFIRST_OPENSEARCH_USERNAME', '')!,
    password: env('EDFIRST_OPENSEARCH_PASSWORD', '')!,
  },

  snsTopicArn: env('EDFIRST_SNS_TOPIC_ARN', '')!,

  chain: {
    ...chainConfig,
    /** Settlement key. Server-side only; never reaches a bundle. */
    settlementPrivateKey: env('EDFIRST_SETTLEMENT_PRIVATE_KEY', '')!,
  },

  bedrock: {
    textModelId: modelConfig.textModelId,
    visionModelId: modelConfig.visionModelId,
    embeddingModelId: modelConfig.embeddingModelId,
    maxOutputTokens: modelConfig.maxOutputTokens,
  },

  /** Processing runs in-process locally; Step Functions drives it on AWS. */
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
