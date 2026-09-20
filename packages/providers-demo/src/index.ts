/**
 * Demo provider bundle — the whole platform running with no cloud credentials.
 */
import path from 'node:path';
import type { Chunk, ProviderBundle } from '@edfirst/core';
import { createDemoEmbeddingProvider } from './embeddings.js';
import { createDemoStorageProvider, signObjectUrl, verifyObjectUrl } from './storage.js';
import { createDemoGenerationProvider } from './generation.js';
import {
  createDemoDocumentProvider, createDemoFrameProvider, createDemoTranscriptionProvider,
  DemoCapabilityError,
} from './extraction.js';
import {
  createDemoFaceSignalProvider, createDemoNotificationProvider, createDemoSpeechProvider,
  createDemoTranslationProvider, createDemoVectorIndex, createDemoVisionProvider,
} from './misc.js';
import { createDemoChainProvider } from './chain.js';

export interface DemoBundleOptions {
  dataDir: string;
  publicBaseUrl: string;
  signingSecret: string;
  /** Supplies the chunk corpus to the in-process vector index. */
  loadChunks: () => Promise<Chunk[]>;
  onNotification?: (n: { userId: string; title: string; body: string; href?: string }) => void;
}

export function createDemoProviders(opts: DemoBundleOptions): ProviderBundle {
  const storage = createDemoStorageProvider({
    root: path.join(opts.dataDir, 'objects'),
    publicBaseUrl: opts.publicBaseUrl,
    signingSecret: opts.signingSecret,
  });

  return {
    mode: 'demo',
    storage,
    transcription: createDemoTranscriptionProvider(storage),
    documents: createDemoDocumentProvider(storage),
    frames: createDemoFrameProvider(storage),
    vision: createDemoVisionProvider(storage),
    embeddings: createDemoEmbeddingProvider(),
    generation: createDemoGenerationProvider(),
    translation: createDemoTranslationProvider(),
    speech: createDemoSpeechProvider(),
    faceSignals: createDemoFaceSignalProvider(),
    chain: createDemoChainProvider({ statePath: path.join(opts.dataDir, 'simulated-chain.json') }),
    notifications: createDemoNotificationProvider(opts.onNotification),
    vectors: createDemoVectorIndex(opts.loadChunks),
  };
}

export {
  DemoCapabilityError, signObjectUrl, verifyObjectUrl,
  createDemoStorageProvider, createDemoEmbeddingProvider, createDemoGenerationProvider,
};
export { embedText, DEMO_EMBEDDING_VERSION } from './embeddings.js';
export * from './textkit.js';
