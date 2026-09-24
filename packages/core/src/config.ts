/**
 * Runtime configuration.
 *
 * Everything an operator may need to change lives here and is sourced from
 * environment variables. Nothing in this file contains a secret; secrets are
 * read server-side only (see `apps/api/src/config.ts`).
 */
import type { LanguageCode, PointsRuleId, ProctoringPolicy, RunMode } from './types.js';

const env = (key: string, fallback?: string): string | undefined =>
  (typeof process !== 'undefined' && process.env?.[key]) || fallback;

const num = (key: string, fallback: number): number => {
  const raw = env(key);
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (key: string, fallback: boolean): boolean => {
  const raw = env(key);
  if (raw === undefined) return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
};

/** `demo` needs no cloud credentials and simulates every external call. */
export const runMode: RunMode = env('EDFIRST_MODE', 'demo') === 'connected' ? 'connected' : 'demo';

export const appConfig = {
  productName: 'EdFirst',
  tagline: 'Learn smarter. Stay accountable.',
  mode: runMode,
  /** Version stamped onto generated content so citations stay resolvable. */
  processingVersion: num('EDFIRST_PROCESSING_VERSION', 1),
  scoringRulesVersion: num('EDFIRST_SCORING_RULES_VERSION', 1),
} as const;

/* ------------------------------------------------------------- languages */

export interface LanguageDefinition {
  code: LanguageCode;
  label: string;
  nativeLabel: string;
  /**
    * Voice name for narrated notes. Opaque to the application: it is passed
    * through to whichever speech provider is wired in and forms part of the
    * audio cache key, so changing it regenerates narration rather than
    * serving the previous voice's audio.
    */
  voice: string;
  rtl: boolean;
}

/** Extensible: adding an entry is all that is required to offer a language. */
export const languages: LanguageDefinition[] = [
  { code: 'en', label: 'English', nativeLabel: 'English', voice: env('EDFIRST_VOICE_EN', 'default')!, rtl: false },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', voice: env('EDFIRST_VOICE_HI', 'default')!, rtl: false },
];

export const defaultLanguage: LanguageCode = (env('EDFIRST_DEFAULT_LANGUAGE', 'en') as LanguageCode);

/** Technical terms that must survive translation unchanged. */
export const translationGlossary: Record<string, Record<string, string>> = {
  hi: {
    'standard deviation': 'मानक विचलन (standard deviation)',
    'median': 'माध्यिका (median)',
    'mean': 'माध्य (mean)',
    'quartile': 'चतुर्थक (quartile)',
    'outlier': 'बहिर्मान (outlier)',
    'interquartile range': 'अंतःचतुर्थक परिसर (interquartile range)',
  },
};

/* ---------------------------------------------------------------- points */

export interface PointsRule {
  id: PointsRuleId;
  points: number;
  label: string;
  /** How the idempotency key is scoped, which is what stops point farming. */
  scope: 'per_local_day' | 'per_lecture' | 'per_quiz' | 'per_submission';
  max?: number;
}

export const pointsRules: Record<PointsRuleId, PointsRule> = {
  daily_checkin: { id: 'daily_checkin', points: num('EDFIRST_POINTS_CHECKIN', 5), label: 'Daily check-in', scope: 'per_local_day' },
  lecture_completion: { id: 'lecture_completion', points: num('EDFIRST_POINTS_LECTURE', 25), label: 'Lecture completed', scope: 'per_lecture' },
  first_qualifying_quiz: { id: 'first_qualifying_quiz', points: num('EDFIRST_POINTS_QUIZ', 20), label: 'First qualifying quiz submission', scope: 'per_quiz' },
  strong_quiz_performance: { id: 'strong_quiz_performance', points: num('EDFIRST_POINTS_STRONG_MAX', 15), label: 'Strong quiz performance', scope: 'per_quiz', max: num('EDFIRST_POINTS_STRONG_MAX', 15) },
  peer_explanation_approved: { id: 'peer_explanation_approved', points: num('EDFIRST_POINTS_PEER', 40), label: 'Peer explanation approved', scope: 'per_submission' },
};

/** Score at or above which a peer explanation is invited. */
export const peerTeachingInviteScorePct = num('EDFIRST_PEER_INVITE_SCORE_PCT', 80);

/* ------------------------------------------------------------ completion */

export const completionRules = {
  /** Fraction of a video that must actually have been watched. */
  videoCoverage: num('EDFIRST_COMPLETION_VIDEO_COVERAGE', 0.8),
  /** Fraction of a PDF's pages that must have been viewed. */
  pdfCoverage: num('EDFIRST_COMPLETION_PDF_COVERAGE', 0.8),
  /** A qualifying quiz attempt must also reach this score. */
  quizScorePct: num('EDFIRST_COMPLETION_QUIZ_PCT', 60),
  /** Minimum dwell before a page counts as viewed at all. */
  minPageDwellMs: num('EDFIRST_COMPLETION_MIN_DWELL_MS', 4000),
} as const;

/* ------------------------------------------------------------- retrieval */

export const retrievalConfig = {
  topK: num('EDFIRST_RETRIEVAL_TOP_K', 8),
  rerankTopK: num('EDFIRST_RETRIEVAL_RERANK_K', 24),
  /** Hard cap on characters of evidence handed to the model. */
  maxContextChars: num('EDFIRST_RETRIEVAL_MAX_CONTEXT_CHARS', 12000),
  minScore: num('EDFIRST_RETRIEVAL_MIN_SCORE', 0.12),
  /**
   * Tool calls the tutor may make while looking for evidence, beyond the
   * retrieval it is seeded with. Each one is a round trip to the model, so
   * this trades latency for thoroughness; 1 makes the tutor effectively
   * single-pass.
   */
  agentMaxSteps: num('EDFIRST_TUTOR_MAX_STEPS', 4),
  chunkChars: num('EDFIRST_CHUNK_CHARS', 900),
  chunkOverlapChars: num('EDFIRST_CHUNK_OVERLAP_CHARS', 150),
  embeddingDimensions: num('EDFIRST_EMBEDDING_DIMENSIONS', 256),
} as const;

/* ---------------------------------------------------- confusion detection */

export const confusionConfig = {
  /** Used when the embedding provider recommends nothing and nothing is set. */
  defaultSimilarityThreshold: 0.62,
  /** Set only when an operator overrides the provider's recommendation. */
  similarityThresholdOverride: env('EDFIRST_CONFUSION_SIMILARITY') !== undefined
    ? num('EDFIRST_CONFUSION_SIMILARITY', 0.62)
    : undefined,
  similarityThreshold: num('EDFIRST_CONFUSION_SIMILARITY', 0.62),
  windowDays: num('EDFIRST_CONFUSION_WINDOW_DAYS', 14),
  /** An insight is only surfaced once this many *distinct* students asked. */
  minDistinctStudents: num('EDFIRST_CONFUSION_MIN_STUDENTS', 3),
  maxSamples: num('EDFIRST_CONFUSION_MAX_SAMPLES', 4),
} as const;

/* ------------------------------------------------------------- analytics */

export const analyticsConfig = {
  heatmapBucketSec: num('EDFIRST_HEATMAP_BUCKET_SEC', 15),
  /** Client batches engagement events rather than posting per event. */
  eventBatchSize: num('EDFIRST_ENGAGEMENT_BATCH_SIZE', 25),
  eventFlushMs: num('EDFIRST_ENGAGEMENT_FLUSH_MS', 10000),
  recomputeIntervalMinutes: num('EDFIRST_ANALYTICS_RECOMPUTE_MINUTES', 30),
  /**
   * How long raw per-student playback events are kept. The heatmap they feed is
   * a separate, durable record, so expiring the events costs no instructor
   * insight — it just stops the platform holding a second-by-second history of
   * an individual's viewing for longer than it has a use for.
   */
  eventRetentionDays: num('EDFIRST_ENGAGEMENT_RETENTION_DAYS', 90),
} as const;

/* ------------------------------------------------------------ proctoring */

export const proctoringConfig = {
  /** Platform-wide default; a course may narrow it further. */
  platformPolicy: (env('EDFIRST_PROCTORING_POLICY', 'optional') as ProctoringPolicy),
  retentionDays: num('EDFIRST_PROCTORING_RETENTION_DAYS', 30),
  policyVersion: env('EDFIRST_PROCTORING_POLICY_VERSION', '2026-01-v1')!,
  frameIntervalMs: num('EDFIRST_PROCTORING_FRAME_INTERVAL_MS', 15000),
  segmentSeconds: num('EDFIRST_PROCTORING_SEGMENT_SEC', 30),
  noFaceFlagMs: num('EDFIRST_PROCTORING_NO_FACE_MS', 20000),
  tabSwitchFlagCount: num('EDFIRST_PROCTORING_TAB_SWITCHES', 3),
  enableVisionSignals: bool('EDFIRST_PROCTORING_VISION', false),
  /**
   * Lets a course's instructors watch a qualifying attempt in progress, a
   * frame-interval behind live. Off by default: it changes what the student is
   * consenting to, so it should be a deliberate choice rather than something
   * that arrives with an upgrade.
   */
  enableLiveObservation: bool('EDFIRST_PROCTORING_LIVE', false),
} as const;

/**
 * What the student is told before consenting.
 *
 * This must describe what actually happens, including the parts nobody enjoys
 * disclosing. When `liveObservation` is on, an instructor can watch the
 * attempt while it is in progress — materially different from being recorded
 * for later review, and the difference is exactly what a student would want to
 * know. Changing this text means bumping
 * `EDFIRST_PROCTORING_POLICY_VERSION`, because consent already captured was
 * given against the words that were shown at the time.
 */
export const proctoringDisclosure = (
  retentionDays: number,
  liveObservation = proctoringConfig.enableLiveObservation,
): string =>
  [
    'Your webcam will record continuously for the duration of this attempt.',
    ...(liveObservation
      ? ['This course’s instructors may also watch your attempt while it is in progress, a short delay behind live.']
      : []),
    'The recording is linked only to this attempt and is visible only to this course’s instructors and platform administrators.',
    `It is deleted automatically ${retentionDays} days after the attempt.`,
    'Automated checks (for example, whether a face is visible) produce signals for human review only. They never change your score.',
    'Your score comes from your answers alone.',
    'Recordings are never used for anything other than reviewing the integrity of this attempt, and are excluded from AI tutor context and from course analytics.',
  ].join(' ');

/* ----------------------------------------------------------------- chain */

/**
 * EDU Chain network settings.
 *
 * Verified against the Open Campus developer documentation and chainid.network.
 * Testnet ("Open Campus Codex") is chain id 656476; EDU Chain mainnet is 41923.
 * No contract address is hardcoded — deploy the contract and set
 * `EDFIRST_STAKING_CONTRACT_ADDRESS`.
 */
export const chainConfig = {
  chainId: num('EDFIRST_CHAIN_ID', 656476),
  chainName: env('EDFIRST_CHAIN_NAME', 'EDU Chain Testnet')!,
  rpcUrl: env('EDFIRST_CHAIN_RPC_URL', 'https://rpc.open-campus-codex.gelato.digital')!,
  explorerUrl: env('EDFIRST_CHAIN_EXPLORER_URL', 'https://edu-chain-testnet.blockscout.com')!,
  nativeCurrency: {
    name: env('EDFIRST_CHAIN_CURRENCY_NAME', 'EDU')!,
    symbol: env('EDFIRST_CHAIN_CURRENCY_SYMBOL', 'EDU')!,
    decimals: num('EDFIRST_CHAIN_CURRENCY_DECIMALS', 18),
  },
  faucetUrl: env('EDFIRST_CHAIN_FAUCET_URL', 'https://devdocs.educhain.xyz/start-building/faucet/')!,
  /** Set after deploying `LearningCommitment.sol`. Empty disables staking. */
  contractAddress: env('EDFIRST_STAKING_CONTRACT_ADDRESS', '')!,
  /** ERC-20 used for stakes. Empty means the chain's native currency. */
  stakeTokenAddress: env('EDFIRST_STAKE_TOKEN_ADDRESS', '')!,
  stakeTokenSymbol: env('EDFIRST_STAKE_TOKEN_SYMBOL', 'EDU')!,
  stakeTokenDecimals: num('EDFIRST_STAKE_TOKEN_DECIMALS', 18),
  /** Where forfeited stakes go. Defaults to the contract's treasury. */
  forfeitDestination: env('EDFIRST_FORFEIT_DESTINATION', '')!,
  minStakeWei: env('EDFIRST_MIN_STAKE_WEI', '1000000000000000')!,
  maxStakeWei: env('EDFIRST_MAX_STAKE_WEI', '100000000000000000000')!,
  /** Partial-refund share on a missed goal, fixed and shown before staking. */
  missedRefundBps: num('EDFIRST_MISSED_REFUND_BPS', 0),
  confirmations: num('EDFIRST_CHAIN_CONFIRMATIONS', 1),
} as const;

/* --------------------------------------------------------------- uploads */

export const uploadConfig = {
  maxPdfBytes: num('EDFIRST_MAX_PDF_BYTES', 50 * 1024 * 1024),
  maxVideoBytes: num('EDFIRST_MAX_VIDEO_BYTES', 2 * 1024 * 1024 * 1024),
  maxPeerVideoBytes: num('EDFIRST_MAX_PEER_VIDEO_BYTES', 200 * 1024 * 1024),
  signedUrlTtlSec: num('EDFIRST_SIGNED_URL_TTL_SEC', 900),
  /** Per-user per-day upload quota. */
  dailyUploadQuota: num('EDFIRST_DAILY_UPLOAD_QUOTA', 20),
  allowedPdfTypes: ['application/pdf'],
  allowedVideoTypes: ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'],
} as const;

/* ----------------------------------------------------------- rate limits */

export const rateLimits = {
  tutor: { windowSec: num('EDFIRST_RL_TUTOR_WINDOW', 60), max: num('EDFIRST_RL_TUTOR_MAX', 15) },
  generation: { windowSec: num('EDFIRST_RL_GEN_WINDOW', 300), max: num('EDFIRST_RL_GEN_MAX', 10) },
  upload: { windowSec: num('EDFIRST_RL_UPLOAD_WINDOW', 3600), max: num('EDFIRST_RL_UPLOAD_MAX', 30) },
  audio: { windowSec: num('EDFIRST_RL_AUDIO_WINDOW', 300), max: num('EDFIRST_RL_AUDIO_MAX', 20) },
  default: { windowSec: 60, max: num('EDFIRST_RL_DEFAULT_MAX', 240) },
} as const;

export const leaderboardConfig = {
  size: num('EDFIRST_LEADERBOARD_SIZE', 50),
  recomputeIntervalMinutes: num('EDFIRST_LEADERBOARD_RECOMPUTE_MINUTES', 15),
} as const;
