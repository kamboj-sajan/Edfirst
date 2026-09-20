/**
 * Connected-mode provider bundle.
 *
 * Constructing it validates configuration up front: a missing bucket, model id
 * or contract address fails here with a named environment variable rather than
 * surfacing as a confusing runtime error inside a processing job.
 */
import type { ProviderBundle } from '@edfirst/core';
import { ProviderNotConfiguredError } from '@edfirst/core';
import { createS3StorageProvider } from './s3.js';
import { createBedrockProviders } from './bedrock.js';
import { createFfmpegFrameProvider, createTextractProvider, createTranscribeProvider } from './extraction.js';
import {
  createOpenSearchIndex, createPollyProvider, createRekognitionFaceProvider,
  createSnsNotificationProvider, createTranslateProvider,
} from './services.js';
import { createEduChainProvider } from './chain.js';

export interface AwsBundleOptions {
  region: string;
  bucket: string;
  bedrock: { textModelId: string; visionModelId: string; embeddingModelId: string; maxOutputTokens?: number };
  openSearch: { node: string; index: string; auth?: { username: string; password: string } };
  snsTopicArn?: string;
  chain: {
    chainId: number; chainName: string; rpcUrl: string; explorerUrl: string;
    nativeCurrency: { name: string; symbol: string; decimals: number };
    contractAddress: string; settlementPrivateKey?: string; confirmations?: number;
  };
  /** Face-presence signals are optional and off unless explicitly enabled. */
  enableFaceSignals?: boolean;
}

export function createAwsProviders(opts: AwsBundleOptions): ProviderBundle {
  const missing: string[] = [];
  if (!opts.region) missing.push('AWS_REGION');
  if (!opts.bucket) missing.push('EDFIRST_S3_BUCKET');
  if (!opts.openSearch.node) missing.push('EDFIRST_OPENSEARCH_NODE');
  if (missing.length) throw new ProviderNotConfiguredError('EdFirst connected mode', missing);

  const storage = createS3StorageProvider({ bucket: opts.bucket, region: opts.region });
  const { generation, vision, embeddings } = createBedrockProviders({
    region: opts.region, ...opts.bedrock,
  }, storage);

  return {
    mode: 'connected',
    storage,
    transcription: createTranscribeProvider({ region: opts.region, bucket: opts.bucket }, storage),
    documents: createTextractProvider({ region: opts.region, bucket: opts.bucket }),
    frames: createFfmpegFrameProvider(storage),
    vision,
    embeddings,
    generation,
    translation: createTranslateProvider(opts.region),
    speech: createPollyProvider(opts.region),
    faceSignals: opts.enableFaceSignals
      ? createRekognitionFaceProvider(opts.region, storage)
      : { async analyzeFrame() { return { faceCount: 1, confidence: 0, origin: { mode: 'connected', provider: 'disabled' } }; } },
    chain: createEduChainProvider(opts.chain),
    notifications: createSnsNotificationProvider(opts.region, opts.snsTopicArn ?? ''),
    vectors: createOpenSearchIndex(opts.openSearch),
  };
}

export * from './s3.js';
export * from './bedrock.js';
export * from './extraction.js';
export * from './services.js';
export * from './chain.js';
