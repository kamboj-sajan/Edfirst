/**
 * Builds the provider bundle for the configured mode.
 *
 * Demo mode needs no credentials. Connected mode is the self-hosted bundle —
 * Postgres and pgvector, the Gemini API, S3-compatible or local objects — and
 * it validates its configuration as it constructs each provider, so a missing
 * setting fails at startup with the variable's name rather than deep inside a
 * processing job.
 */
import type { ProviderBundle } from '@edfirst/core';
import { retrievalConfig } from '@edfirst/core';
import { createDemoProviders } from '@edfirst/providers-demo';
import { createSelfHostProviders } from '@edfirst/providers-selfhost';
import { config } from '../config.js';
import { PostgresDocumentStore, repositories } from '../repos/index.js';

let bundle: ProviderBundle | undefined;

export function providers(): ProviderBundle {
  if (bundle) return bundle;

  if (config.mode === 'connected') {
    const store = repositories().store;
    if (!(store instanceof PostgresDocumentStore)) {
      throw new Error(
        'Connected mode stores its retrieval index in the same Postgres database as the ' +
        'document store. Set EDFIRST_STORE=postgres and provide DATABASE_URL.',
      );
    }

    bundle = createSelfHostProviders({
      dataDir: config.dataDir,
      publicBaseUrl: config.publicApiUrl,
      signingSecret: config.storageSigningSecret,
      ...(config.s3Compatible.endpoint && config.bucket
        ? {
            objectStore: {
              bucket: config.bucket,
              endpoint: config.s3Compatible.endpoint,
              region: config.region,
              accessKeyId: config.s3Compatible.accessKeyId,
              secretAccessKey: config.s3Compatible.secretAccessKey,
              forcePathStyle: config.s3Compatible.forcePathStyle,
            },
          }
        : {}),
      gemini: {
        apiKey: config.gemini.apiKey,
        ...(config.gemini.textModel ? { textModel: config.gemini.textModel } : {}),
        ...(config.gemini.visionModel ? { visionModel: config.gemini.visionModel } : {}),
        ...(config.gemini.embeddingModel ? { embeddingModel: config.gemini.embeddingModel } : {}),
        ...(config.gemini.transcribeModel ? { transcribeModel: config.gemini.transcribeModel } : {}),
        maxOutputTokens: config.gemini.maxOutputTokens,
      },
      embeddingDimensions: config.gemini.embeddingDimensions,
      maxContextChars: retrievalConfig.maxContextChars,
      pool: store.connectionPool,
      chunksTable: config.postgres.chunksTable,
      enableFaceSignals: config.enableFaceSignals,
      chain: {
        chainId: config.chain.chainId,
        chainName: config.chain.chainName,
        rpcUrl: config.chain.rpcUrl,
        explorerUrl: config.chain.explorerUrl,
        nativeCurrency: config.chain.nativeCurrency,
        contractAddress: config.chain.contractAddress,
        settlementPrivateKey: config.chain.settlementPrivateKey,
        confirmations: config.chain.confirmations,
      },
    });
    return bundle;
  }

  bundle = createDemoProviders({
    dataDir: config.dataDir,
    publicBaseUrl: config.publicApiUrl,
    signingSecret: config.storageSigningSecret,
    // The in-process index reads the same chunks the repository persists, so
    // demo retrieval works against real stored content.
    loadChunks: () => repositories().allChunks(),
  });
  return bundle;
}

/** Test seam. */
export function setProviders(next: ProviderBundle | undefined): void {
  bundle = next;
}
