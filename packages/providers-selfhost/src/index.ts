/**
 * The self-hosted provider bundle.
 *
 * One hosted dependency (the Gemini API, on its free tier) and everything else
 * running on infrastructure you already have: Postgres for the document store
 * and for retrieval, the local filesystem for objects, ffmpeg and pdfjs for
 * extraction. No always-on billed service, and no credential beyond one API
 * key and one database URL.
 *
 * Honesty about what is live and what is not is per-provider, not per-bundle.
 * Storage, extraction, retrieval, generation, vision and transcription are all
 * genuinely live here and say so. Text-to-speech and face signals have no free
 * self-hosted implementation in this bundle, so they keep their simulated
 * origin and the interface renders the Simulated badge over them — which is
 * the honest outcome, not a silent downgrade.
 */
import path from 'node:path';
import type {
  DocumentExtractionProvider, FrameExtractionProvider, ProviderBundle,
  ProviderOrigin, StorageProvider,
} from '@edfirst/core';
import {
  createDemoDocumentProvider, createDemoFaceSignalProvider, createDemoFrameProvider,
  createDemoNotificationProvider, createDemoSpeechProvider, createDemoStorageProvider,
} from '@edfirst/providers-demo';
import { createS3StorageProvider } from './s3.js';
import { createEduChainProvider, createUnconfiguredChainProvider } from './chain.js';
import { Pool } from 'pg';
import {
  GeminiClient, createGeminiGenerationProvider, createGeminiTranslationProvider,
  createGeminiVisionProvider,
} from './gemini.js';
import { createGeminiEmbeddingProvider } from './embeddings.js';
import { createPgVectorIndex } from './pgvector.js';
import { createSelfHostTranscriptionProvider } from './transcription.js';

export interface SelfHostBundleOptions {
  /**
   * Where objects live when no object store is configured. Must be a
   * persistent volume, not a container layer.
   */
  dataDir: string;
  /**
   * S3-compatible object storage — Cloudflare R2, MinIO, Backblaze. Set it and
   * objects go there instead of to `dataDir`, which is what lets this deploy
   * to a host with an ephemeral filesystem.
   */
  objectStore?: {
    bucket: string;
    endpoint: string;
    region?: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
  };
  publicBaseUrl: string;
  signingSecret: string;
  gemini: {
    apiKey: string;
    textModel?: string;
    visionModel?: string;
    embeddingModel?: string;
    transcribeModel?: string;
    maxOutputTokens?: number;
  };
  embeddingDimensions: number;
  maxContextChars: number;
  /** Shared with the document store so one process opens one pool. */
  pool: Pool;
  /** Retrieval table name, so one database can host several stages. */
  chunksTable?: string;
  chain: Parameters<typeof createEduChainProvider>[0];
  /**
   * Whether server-side face-presence signals were asked for. This bundle has
   * no detector, so the only supported value is false — see the check below.
   */
  enableFaceSignals?: boolean;
  onNotification?: (n: { userId: string; title: string; body: string; href?: string }) => void;
}

/**
 * Rewrites the origin on a provider's results.
 *
 * The reused implementations report `mode: 'demo'` because that is the bundle
 * they were written for. The work they do here is identical and genuinely
 * live — writing a file to disk, parsing a PDF with pdfjs — so reporting it as
 * simulated would be the inaccurate label, not the cautious one. This never
 * relabels a *simulated* result: it is applied only to providers whose output
 * is real in both bundles.
 */
const liveOrigin = (provider: string): ProviderOrigin => ({ mode: 'connected', provider });

function reOriginStorage(inner: StorageProvider, origin: ProviderOrigin): StorageProvider {
  return {
    ...inner,
    async createUploadUrl(input) {
      return { ...(await inner.createUploadUrl(input)), origin };
    },
    async createDownloadUrl(key, ttlSec) {
      return { ...(await inner.createDownloadUrl(key, ttlSec)), origin };
    },
  };
}

function reOriginDocuments(
  inner: DocumentExtractionProvider, origin: ProviderOrigin,
): DocumentExtractionProvider {
  return {
    async extract(input) {
      return { ...(await inner.extract(input)), origin };
    },
  };
}

function reOriginFrames(
  inner: FrameExtractionProvider, origin: ProviderOrigin,
): FrameExtractionProvider {
  return {
    async extractFrames(input) {
      return { ...(await inner.extractFrames(input)), origin };
    },
  };
}

export function createSelfHostProviders(opts: SelfHostBundleOptions): ProviderBundle {
  /**
   * Refuse to start rather than supervise nobody.
   *
   * This bundle has no face detector. Left to default, the stand-in reports
   * "one face, zero confidence" for every frame, which produces no signals at
   * all — so `EDFIRST_PROCTORING_VISION=true` would run an exam under the
   * belief that faces were being monitored while nothing whatsoever was
   * watching. A silent no-op is the wrong failure for a supervision feature:
   * the institution is misled, and so is the student who was told at consent
   * time what was happening.
   *
   * The obvious implementation — send the webcam frames to Gemini — is
   * deliberately not offered. On the free tier Google uses submitted content
   * to improve its products and human reviewers may read API input, and
   * student webcam capture is not content to hand over on a default.
   */
  if (opts.enableFaceSignals) {
    throw new Error(
      'EDFIRST_PROCTORING_VISION=true is not supported by the self-hosted bundle: it has no '
      + 'face detector, and enabling it would report no signals while appearing to supervise. '
      + 'Set EDFIRST_PROCTORING_VISION=false. Client-side signals (camera availability, tab '
      + 'visibility, page focus) keep working and still flag for a human reviewer. '
      + 'Server-side face detection would need a detector that runs on the student\'s own '
      + 'device, so that webcam frames never leave it.',
    );
  }

  const storage = opts.objectStore
    ? createS3StorageProvider({
        bucket: opts.objectStore.bucket,
        // R2 ignores the region but the SDK requires one.
        region: opts.objectStore.region || 'auto',
        endpoint: opts.objectStore.endpoint,
        accessKeyId: opts.objectStore.accessKeyId,
        secretAccessKey: opts.objectStore.secretAccessKey,
        ...(opts.objectStore.forcePathStyle !== undefined
          ? { forcePathStyle: opts.objectStore.forcePathStyle }
          : {}),
      })
    : reOriginStorage(
        createDemoStorageProvider({
          root: path.join(opts.dataDir, 'objects'),
          publicBaseUrl: opts.publicBaseUrl,
          signingSecret: opts.signingSecret,
        }),
        liveOrigin('local-filesystem'),
      );

  const gemini = new GeminiClient({
    apiKey: opts.gemini.apiKey,
    ...(opts.gemini.textModel ? { textModel: opts.gemini.textModel } : {}),
    ...(opts.gemini.visionModel ? { visionModel: opts.gemini.visionModel } : {}),
    ...(opts.gemini.maxOutputTokens ? { maxOutputTokens: opts.gemini.maxOutputTokens } : {}),
    storage,
  });

  return {
    mode: 'connected',
    storage,
    transcription: createSelfHostTranscriptionProvider({
      apiKey: opts.gemini.apiKey,
      ...(opts.gemini.transcribeModel ? { model: opts.gemini.transcribeModel } : {}),
      storage,
    }),
    documents: reOriginDocuments(createDemoDocumentProvider(storage), liveOrigin('pdfjs')),
    frames: reOriginFrames(createDemoFrameProvider(storage), liveOrigin('ffmpeg')),
    vision: createGeminiVisionProvider(gemini),
    embeddings: createGeminiEmbeddingProvider({
      apiKey: opts.gemini.apiKey,
      ...(opts.gemini.embeddingModel ? { model: opts.gemini.embeddingModel } : {}),
      dimensions: opts.embeddingDimensions,
    }),
    generation: createGeminiGenerationProvider(gemini, { maxContextChars: opts.maxContextChars }),
    translation: createGeminiTranslationProvider(gemini),
    // No free self-hosted implementation in this bundle. Kept simulated and
    // badged rather than removed, so the feature still demonstrates and the
    // interface tells the truth about it.
    speech: createDemoSpeechProvider(),
    faceSignals: createDemoFaceSignalProvider(),
    chain: opts.chain.contractAddress
      ? createEduChainProvider(opts.chain)
      : createUnconfiguredChainProvider(opts.chain),
    notifications: createDemoNotificationProvider(opts.onNotification),
    vectors: createPgVectorIndex({
      pool: opts.pool,
      dimensions: opts.embeddingDimensions,
      ...(opts.chunksTable ? { tableName: opts.chunksTable } : {}),
    }),
  };
}

export * from './gemini.js';
export * from './embeddings.js';
export * from './pgvector.js';
export * from './transcription.js';
export * from './s3.js';
export * from './chain.js';
