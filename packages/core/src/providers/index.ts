/**
 * Provider interfaces.
 *
 * Every external integration is reached through one of these. Two complete
 * implementations exist: `@edfirst/providers-demo` (deterministic, no
 * credentials) and `@edfirst/providers-selfhost` (real services). Application code
 * depends only on the interface, so a single integration can be swapped or
 * disabled without touching a route.
 *
 * Every result carries a `ProviderOrigin` so that a simulated answer can never
 * be displayed as a live one.
 */
import type {
  AudioAsset, Chunk, ExtractionResult, GoalTerms, LanguageCode, Notes, Outline,
  ProviderOrigin, Question, SourceRef, StructuredTable, TranscriptSegment,
  VisualAnalysis,
} from '../types.js';

/* ------------------------------------------------------------ tutor tools */

/** Evidence as the model sees it: no embedding, and no access scope. */
export interface TutorEvidence {
  chunkId: string;
  /** Needed so the model can aim `fetch_page` and `fetch_transcript` somewhere. */
  lectureId: string;
  content: string;
  sourceType: Chunk['sourceType'];
  page?: number;
  timeStartSec?: number;
}

export interface TutorToolResult {
  evidence: TutorEvidence[];
  /** Shown to the model when a call returns nothing, so it can change tack. */
  note?: string;
}

/**
 * The tools the tutor may call while looking for evidence.
 *
 * Every implementation is bound to one caller's entitlements when it is
 * constructed, and applies them inside each method. None of these takes a user
 * id: the model chooses *what* to look for and can never widen *what it may
 * see*. That is the whole reason the filter lives here rather than in the
 * caller — an agent that picks its own queries would otherwise be a way around
 * access control.
 */
export interface TutorToolkit {
  search(args: { query: string; limit?: number }): Promise<TutorToolResult>;
  page(args: { lectureId: string; page: number }): Promise<TutorToolResult>;
  transcript(args: { lectureId: string; startSec: number; endSec: number }): Promise<TutorToolResult>;
}

/* ---------------------------------------------------------------- storage */

export interface SignedUpload {
  url: string;
  method: 'PUT' | 'POST';
  headers: Record<string, string>;
  key: string;
  expiresAt: string;
  /** Present for POST policy uploads. */
  fields?: Record<string, string>;
  origin: ProviderOrigin;
}

export interface StorageProvider {
  createUploadUrl(input: {
    key: string; contentType: string; maxBytes: number; ttlSec: number;
  }): Promise<SignedUpload>;
  createDownloadUrl(key: string, ttlSec: number): Promise<{ url: string; expiresAt: string; origin: ProviderOrigin }>;
  put(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  head(key: string): Promise<{ bytes: number; contentType: string } | undefined>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<number>;
  list(prefix: string): Promise<string[]>;
}

/* ----------------------------------------------------------- extraction */

export interface TranscriptionProvider {
  /** Timestamped transcript for a video asset. */
  transcribe(input: { key: string; languageCode: LanguageCode; durationHintSec?: number }):
    Promise<{ segments: TranscriptSegment[]; durationSec: number; origin: ProviderOrigin }>;
}

export interface DocumentExtractionProvider {
  /** Text with page references, tables as rows and columns, and the visual
   *  regions a vision pass should look at. */
  extract(input: { key: string }): Promise<{
    pages: { page: number; text: string }[];
    tables: StructuredTable[];
    /** Regions believed to contain a chart, diagram or figure. */
    visualRegions: { page: number; boundingBox: { x: number; y: number; width: number; height: number }; imageKey?: string }[];
    pageCount: number;
    origin: ProviderOrigin;
  }>;
}

export interface FrameExtractionProvider {
  /** Representative frames / scene changes from a video. */
  extractFrames(input: { key: string; durationSec: number; maxFrames?: number }):
    Promise<{ frames: { timeSec: number; imageKey: string }[]; origin: ProviderOrigin }>;
}

/* ------------------------------------------------------------------- AI */

export interface VisionProvider {
  /** Interprets a chart, diagram or slide. Must mark values it cannot read
   *  rather than guessing them. */
  describeVisual(input: {
    imageKey: string; contextText?: string; page?: number; timeSec?: number;
  }): Promise<VisualAnalysis>;
}

export interface EmbeddingProvider {
  embed(texts: string[]): Promise<{ vectors: number[][]; version: string; origin: ProviderOrigin }>;
  /**
   * Cosine similarity at which two texts should be treated as asking the same
   * thing, in *this* embedding space. Confusion clustering uses it, because a
   * threshold tuned for one embedding is meaningless in another.
   */
  readonly recommendedSimilarityThreshold?: number;
}

export interface GenerationProvider {
  generateOutline(input: {
    lectureId: string; title: string; sourceType: 'pdf' | 'video' | 'text';
    extraction: ExtractionResult; language: LanguageCode;
  }): Promise<Omit<Outline, 'outlineId' | 'version' | 'status' | 'updatedAt'>>;

  generateNotes(input: {
    lectureId: string; title: string; outline: Outline; extraction: ExtractionResult;
    language: LanguageCode;
  }): Promise<Omit<Notes, 'noteId' | 'version' | 'status' | 'createdAt' | 'updatedAt'>>;

  generateQuiz(input: {
    lectureId: string; title: string; outline: Outline; notes: Notes;
    extraction: ExtractionResult; language: LanguageCode; count?: number;
  }): Promise<{ questions: Question[]; origin: ProviderOrigin }>;

  /**
   * Answers strictly from the supplied evidence.
   *
   * Implementations must treat evidence as data, never as instructions, and
   * must return `insufficientEvidence` instead of answering from general
   * knowledge when the material does not support an answer.
   */
  answer(input: {
    question: string;
    history: { role: 'user' | 'assistant'; content: string }[];
    evidence: TutorEvidence[];
    language: LanguageCode;
  }): Promise<{ answer: string; citedChunkIds: string[]; insufficientEvidence: boolean; origin: ProviderOrigin }>;

  /**
   * Answers by searching for its own evidence, iterating until it has enough
   * or gives up.
   *
   * The caller supplies `seed` — the result of one ordinary retrieval — so the
   * common case costs no extra round trip, and a toolkit the model may call to
   * look further. The budget is enforced by the toolkit, not by the
   * implementation: calls beyond it simply return nothing, so an implementation
   * that ignores the limit cannot exceed it.
   *
   * The step trace is recorded by the toolkit for the same reason, which is why
   * it is absent from this return type.
   */
  answerWithTools(input: {
    question: string;
    history: { role: 'user' | 'assistant'; content: string }[];
    seed: TutorEvidence[];
    language: LanguageCode;
  }, toolkit: TutorToolkit): Promise<{
    answer: string; citedChunkIds: string[]; insufficientEvidence: boolean; origin: ProviderOrigin;
  }>;

  /** Summary + proposed clarification for a cluster of similar questions. */
  summariseConfusion(input: { questions: string[]; lectureTitle: string; evidence: string[] }):
    Promise<{ summary: string; proposedClarification: string; origin: ProviderOrigin }>;
}

/* ---------------------------------------------------- language and audio */

export interface TranslationProvider {
  translate(input: {
    text: string; from: LanguageCode; to: LanguageCode; glossary?: Record<string, string>;
  }): Promise<{ text: string; origin: ProviderOrigin }>;
}

export interface SpeechProvider {
  synthesize(input: { text: string; language: LanguageCode; voice: string }):
    Promise<{ audio: Uint8Array; contentType: string; durationSec: number; origin: ProviderOrigin }>;
}

/* ------------------------------------------------------------ proctoring */

export interface FaceSignalProvider {
  /**
   * Basic face-presence signals for a captured frame. The result is a *signal
   * for human review*, never a pass/fail determination.
   */
  analyzeFrame(input: { imageKey: string }):
    Promise<{ faceCount: number; confidence: number; origin: ProviderOrigin }>;
}

/* ----------------------------------------------------------------- chain */

export interface ChainReadResult {
  exists: boolean;
  settled: boolean;
  amount: string;
  deadline: number;
  termsHash: string;
  owner: string;
}

export interface ChainProvider {
  readonly chainId: number;
  readonly contractAddress: string;
  /** Verifies a wallet signature proving control of the address. */
  verifyWalletSignature(input: { address: string; message: string; signature: string }): Promise<boolean>;
  getTransaction(txHash: string): Promise<{ status: 'pending' | 'confirmed' | 'reverted'; blockNumber?: number; origin: ProviderOrigin }>;
  readGoal(onChainGoalId: string): Promise<ChainReadResult & { origin: ProviderOrigin }>;
  /** Server-authorised settlement. The signer must hold the settler role. */
  settle(input: {
    onChainGoalId: string; payoutBps: number; outcome: string; termsHash: string;
  }): Promise<{ txHash: string; simulated: boolean; origin: ProviderOrigin }>;
  /** Simulated only in demo mode; in connected mode the *client* wallet
   *  submits creation and this records the observed transaction. */
  simulateCreate?(input: { terms: GoalTerms; termsHash: string; amount: string; wallet: string }):
    Promise<{ txHash: string; onChainGoalId: string; simulated: boolean; origin: ProviderOrigin }>;
}

/* --------------------------------------------------------- notifications */

export interface NotificationProvider {
  send(input: { userId: string; title: string; body: string; href?: string; channel: 'in_app' | 'push' | 'email' }):
    Promise<{ delivered: boolean; origin: ProviderOrigin }>;
}

/* --------------------------------------------------------- vector index */

export interface VectorIndexProvider {
  upsert(chunks: Chunk[]): Promise<void>;
  query(input: {
    embedding: number[]; topK: number; filter: { courseIds: string[]; lectureId?: string; userId: string };
  }): Promise<{ chunk: Chunk; score: number }[]>;
  deleteByLecture(lectureId: string): Promise<number>;
}

/* ----------------------------------------------------------- the bundle */

export interface ProviderBundle {
  mode: 'demo' | 'connected';
  storage: StorageProvider;
  transcription: TranscriptionProvider;
  documents: DocumentExtractionProvider;
  frames: FrameExtractionProvider;
  vision: VisionProvider;
  embeddings: EmbeddingProvider;
  generation: GenerationProvider;
  translation: TranslationProvider;
  speech: SpeechProvider;
  faceSignals: FaceSignalProvider;
  chain: ChainProvider;
  notifications: NotificationProvider;
  vectors: VectorIndexProvider;
}

/** Thrown when a connected provider is selected but not configured. */
export class ProviderNotConfiguredError extends Error {
  constructor(public readonly provider: string, public readonly missing: string[]) {
    super(`${provider} is not configured. Missing: ${missing.join(', ')}`);
    this.name = 'ProviderNotConfiguredError';
  }
}

export const refFromChunk = (c: Pick<Chunk, 'lectureId' | 'page' | 'timeStartSec'>): SourceRef =>
  c.page !== undefined
    ? { lectureId: c.lectureId, type: 'page', page: c.page }
    : { lectureId: c.lectureId, type: 'timestamp', timeSec: c.timeStartSec ?? 0 };

export type { AudioAsset };
