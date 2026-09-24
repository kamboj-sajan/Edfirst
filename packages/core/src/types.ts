/**
 * EdFirst domain model.
 *
 * Every persisted entity in the platform is described here. The API, the demo
 * seed and the web client all share these definitions so that a field can only
 * mean one thing across the stack.
 *
 * Conventions
 *  - All timestamps are ISO-8601 strings in UTC unless the name ends in
 *    `LocalDate`, which is a `YYYY-MM-DD` string resolved in the *profile*
 *    timezone (see `domain/streaks.ts`).
 *  - All durations are seconds unless the name ends in `Ms`.
 *  - `version` fields are monotonic integers. Generated content is never
 *    mutated in place; a new version is written so that annotations and
 *    citations created against an older version keep resolving.
 */

export type RunMode = 'demo' | 'connected';

/** Attached to every provider result so the UI can never present a simulated
 *  result as a live one. */
export interface ProviderOrigin {
  mode: RunMode;
  /** Human readable provider name, e.g. "gemini" or "demo-deterministic". */
  provider: string;
  /** Model / service identifier actually used, when the provider exposes one. */
  model?: string;
}

export type Role = 'student' | 'instructor' | 'admin';

export type LanguageCode = 'en' | 'hi' | (string & {});

/* ------------------------------------------------------------------ users */

export interface UserProfile {
  userId: string;
  email: string;
  displayName: string;
  role: Role;
  preferredLanguage: LanguageCode;
  /** IANA timezone, e.g. "Asia/Kolkata". Drives streak day boundaries. */
  timezone: string;
  interests: string[];
  walletAddress?: string;
  /** Set once the wallet proved ownership by signing the association nonce. */
  walletVerifiedAt?: string;
  leaderboardVisible: boolean;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ---------------------------------------------------------------- courses */

export type CourseVisibility = 'private' | 'enrolled' | 'public';
export type ProctoringPolicy = 'required' | 'optional' | 'disabled';

export interface Course {
  courseId: string;
  title: string;
  description: string;
  /** Instructor (or student, for a personal course) who owns the course. */
  ownerId: string;
  visibility: CourseVisibility;
  language: LanguageCode;
  /** Whether webcam proctoring applies to quiz attempts tied to staked goals. */
  proctoringPolicy: ProctoringPolicy;
  /** True for a student's own personal workspace course. */
  personal: boolean;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Enrollment {
  courseId: string;
  userId: string;
  role: 'student' | 'instructor';
  joinedAt: string;
}

/* --------------------------------------------------------------- lectures */

export type SourceType = 'pdf' | 'video' | 'text';

export type LectureStatus =
  | 'uploaded'
  | 'queued'
  | 'extracting'
  | 'analyzing_visuals'
  | 'generating_outline'
  | 'generating_notes'
  | 'generating_quiz'
  | 'indexing'
  | 'ready'
  | 'partially_ready'
  | 'failed';

export interface Lecture {
  lectureId: string;
  courseId: string;
  title: string;
  description: string;
  sourceLanguage: LanguageCode;
  sourceType: SourceType;
  /** Storage key of the uploaded source asset. */
  assetKey?: string;
  contentType?: string;
  bytes?: number;
  durationSec?: number;
  pageCount?: number;
  status: LectureStatus;
  /** Present when status is `partially_ready` or `failed`. */
  statusDetail?: string;
  order: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SourceAsset {
  assetId: string;
  lectureId: string;
  key: string;
  contentType: string;
  bytes: number;
  /** SHA-256 of the uploaded bytes; used to make processing idempotent. */
  checksum?: string;
  kind: 'source' | 'frame' | 'page-render' | 'audio' | 'proctoring' | 'peer';
  page?: number;
  timeSec?: number;
  createdAt: string;
}

/* ------------------------------------------------------- processing jobs */

export type StageName =
  | 'uploaded'
  | 'queued'
  | 'extracting'
  | 'analyzing_visuals'
  | 'generating_outline'
  | 'generating_notes'
  | 'generating_quiz'
  | 'indexing';

export type StageStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

export interface StageState {
  stage: StageName;
  status: StageStatus;
  attempts: number;
  startedAt?: string;
  finishedAt?: string;
  /** Operator-facing message. Never contains user content. */
  error?: string;
  retryable?: boolean;
  /** Storage key of the persisted intermediate result, so a later stage can be
   *  retried without re-running this one. */
  artifactKey?: string;
}

export interface ProcessingJob {
  jobId: string;
  lectureId: string;
  courseId: string;
  /** Derived from the asset checksum; duplicate events resolve to the same job. */
  idempotencyKey: string;
  stages: StageState[];
  overallStatus: LectureStatus;
  processingVersion: number;
  createdAt: string;
  updatedAt: string;
}

/* ----------------------------------------------------- extracted content */

export interface TableCell { text: string; confidence?: number }
export interface StructuredTable {
  tableId: string;
  caption?: string;
  headers: string[];
  rows: TableCell[][];
  page?: number;
  timeSec?: number;
}

/** A chart / diagram the vision step interpreted. Values the model could not
 *  read confidently are marked, never guessed. */
export interface VisualAnalysis {
  visualId: string;
  kind: 'chart' | 'diagram' | 'slide' | 'image';
  title?: string;
  axes?: { x?: string; y?: string };
  legend?: string[];
  units?: string;
  /** Readable values. `uncertain: true` means the model could not resolve it. */
  values?: { label: string; value?: number; text?: string; uncertain?: boolean }[];
  trends?: string[];
  description: string;
  page?: number;
  timeSec?: number;
  /** Storage key of the rendered region or frame this came from. */
  imageKey?: string;
  boundingBox?: { x: number; y: number; width: number; height: number };
  uncertain: boolean;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
}

export interface ExtractionResult {
  lectureId: string;
  processingVersion: number;
  text: { page?: number; timeStartSec?: number; timeEndSec?: number; text: string }[];
  transcript?: TranscriptSegment[];
  tables: StructuredTable[];
  visuals: VisualAnalysis[];
  pageCount?: number;
  durationSec?: number;
  origin: ProviderOrigin;
}

/* ------------------------------------------------------ retrieval chunks */

export type ChunkSourceType = 'text' | 'transcript' | 'table' | 'chart' | 'diagram' | 'peer';

export interface Chunk {
  chunkId: string;
  courseId: string;
  lectureId: string;
  /** `course:<id>` for shared course material, `user:<id>` for private uploads. */
  accessScope: string;
  sourceType: ChunkSourceType;
  page?: number;
  timeStartSec?: number;
  timeEndSec?: number;
  /** Key of the artifact this chunk came from (page render, frame, table json). */
  artifactRef?: string;
  content: string;
  structured?: StructuredTable | VisualAnalysis;
  embedding: number[];
  embeddingVersion: string;
  processingVersion: number;
}

/* ---------------------------------------------------------------- outline */

export interface OutlineSection {
  sectionId: string;
  title: string;
  level: 1 | 2;
  page?: number;
  pageEnd?: number;
  timeStartSec?: number;
  timeEndSec?: number;
  children?: OutlineSection[];
  /** Set when an instructor renamed or reordered this entry. */
  editedAt?: string;
}

export interface Outline {
  outlineId: string;
  lectureId: string;
  version: number;
  language: LanguageCode;
  sections: OutlineSection[];
  status: 'generated' | 'edited' | 'published';
  generatedAt: string;
  updatedAt: string;
  origin: ProviderOrigin;
}

/* ------------------------------------------------------------------ notes */

/** A pointer back into the source material. Selecting one navigates the
 *  viewer to exactly this page or timestamp. */
export interface SourceRef {
  lectureId: string;
  type: 'page' | 'timestamp';
  page?: number;
  timeSec?: number;
  /** Optional quoted evidence, used to highlight within the page. */
  quote?: string;
  artifactRef?: string;
}

export interface NoteSection {
  sectionId: string;
  outlineSectionId?: string;
  heading: string;
  /** Markdown. May contain tables and LaTeX-style math delimited by $ … $. */
  body: string;
  keyConcepts: string[];
  definitions: { term: string; definition: string }[];
  formulas: { label?: string; expression: string; notation?: string }[];
  workedExamples: { prompt: string; solution: string }[];
  tables: StructuredTable[];
  charts: VisualAnalysis[];
  refs: SourceRef[];
}

export interface Notes {
  noteId: string;
  lectureId: string;
  version: number;
  language: LanguageCode;
  overview: string;
  objectives: string[];
  sections: NoteSection[];
  takeaways: string[];
  revisionSummary: string;
  status: 'generated' | 'edited' | 'published';
  /** Set when an instructor published an edited revision. */
  editedBy?: string;
  createdAt: string;
  updatedAt: string;
  origin: ProviderOrigin;
}

export interface Annotation {
  annotationId: string;
  userId: string;
  lectureId: string;
  noteVersion: number;
  sectionId: string;
  /** `bookmark` has no body. */
  kind: 'bookmark' | 'note';
  body?: string;
  createdAt: string;
}

/* ------------------------------------------------------------------ quiz */

export type QuestionType = 'mcq' | 'short';
export type Difficulty = 'easy' | 'medium' | 'hard';

export interface QuestionOption { optionId: string; text: string }

export interface Question {
  questionId: string;
  type: QuestionType;
  topic: string;
  difficulty: Difficulty;
  text: string;
  options?: QuestionOption[];
  /** Server-side only. Stripped by `redactQuestion` before reaching a client. */
  correctOptionId?: string;
  /** Server-side only. Rubric for short answers. */
  rubric?: { mustInclude: string[]; anyOf?: string[]; maxScore: number };
  explanation: string;
  sourceRef: SourceRef;
  generationVersion: number;
}

/** A question as sent to a client before submission: no answer key. */
export type PublicQuestion = Omit<Question, 'correctOptionId' | 'rubric' | 'explanation'>;

export interface Quiz {
  quizId: string;
  lectureId: string;
  version: number;
  language: LanguageCode;
  questions: Question[];
  published: boolean;
  /** Questions rejected by validation, kept for the admin dashboard. */
  rejected?: { reason: string; raw: unknown }[];
  createdAt: string;
  updatedAt: string;
  origin: ProviderOrigin;
}

export type AttemptMode = 'practice' | 'qualifying';

export interface AttemptResponse {
  questionId: string;
  optionId?: string;
  text?: string;
  timeSpentMs: number;
  correct?: boolean;
  awarded?: number;
  maxScore?: number;
  /** Rubric grading was inconclusive; an instructor should review. */
  needsReview?: boolean;
  feedback?: string;
}

export interface Attempt {
  attemptId: string;
  quizId: string;
  lectureId: string;
  courseId: string;
  userId: string;
  mode: AttemptMode;
  /** Frozen at attempt start so later regeneration cannot change scoring. */
  quizVersion: number;
  scoringRulesVersion: number;
  startedAt: string;
  submittedAt?: string;
  expiresAt?: string;
  responses: AttemptResponse[];
  score?: number;
  maxScore?: number;
  topicBreakdown?: { topic: string; correct: number; total: number }[];
  /** Linked when the attempt was proctored. */
  proctoringSessionId?: string;
  /** Integrity signals were detected; awaits instructor review. */
  flagged?: boolean;
  goalId?: string;
  reviewState?: 'not_required' | 'pending' | 'reviewed';
}

export interface QuestionAggregate {
  quizId: string;
  questionId: string;
  lectureId: string;
  courseId: string;
  attempts: number;
  correct: number;
  avgTimeMs: number;
  /** MCQ only: how often each option was chosen. */
  optionCounts: Record<string, number>;
  computedAt: string;
}

/* ------------------------------------------------------------- the tutor */

export interface Citation {
  chunkId: string;
  lectureId: string;
  sourceType: ChunkSourceType;
  page?: number;
  timeStartSec?: number;
  timeEndSec?: number;
  snippet: string;
}

/** The tools the tutor may call while it looks for evidence. */
export type TutorToolName = 'search_chunks' | 'fetch_page' | 'fetch_transcript';

/**
 * One step of the tutor's search, recorded so an answer can be explained.
 *
 * The trace is produced by the guard that wraps the toolkit, never by the
 * model or its provider. A provider therefore cannot report a search it did
 * not perform, which is the only version of this record worth storing.
 */
export interface AgentStep {
  /** 1-based, in the order the steps ran. */
  step: number;
  tool: TutorToolName;
  /** The arguments the model chose, as it supplied them. */
  args: Record<string, unknown>;
  /** How many chunks the tool returned *after* entitlements were applied. */
  returned: number;
  /** Ids returned, so a citation can be traced back to the step that found it. */
  chunkIds: string[];
  durationMs: number;
  /** Set when the call was refused rather than run. */
  skipped?: 'duplicate' | 'budget-exhausted' | 'invalid-arguments';
}

export interface TutorMessage {
  messageId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  /** True when the tutor declined for lack of evidence in the material. */
  insufficientEvidence?: boolean;
  /** How the answer was searched for. Present on agentic answers only. */
  steps?: AgentStep[];
  language: LanguageCode;
  origin?: ProviderOrigin;
  createdAt: string;
  /** Embedding of a user question, reused by confusion detection. */
  embedding?: number[];
}

export interface TutorConversation {
  conversationId: string;
  userId: string;
  courseId: string;
  lectureId?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/* --------------------------------------------------------------- progress */

export interface LectureProgress {
  userId: string;
  lectureId: string;
  courseId: string;
  /** Seconds of distinct video watched, or pages distinctly viewed for a PDF. */
  watchedSec: number;
  pagesViewed: number[];
  quizPassed: boolean;
  bestScorePct?: number;
  completedAt?: string;
  /** Why the server considers this lecture complete. Opening a page never
   *  qualifies on its own — see `domain/completion.ts`. */
  completionEvidence?: CompletionEvidence;
  updatedAt: string;
}

export interface CompletionEvidence {
  rule: string;
  coveragePct: number;
  quizScorePct?: number;
  attemptId?: string;
  recordedAt: string;
}

/* ----------------------------------------------- video engagement events */

export type EngagementEventType =
  | 'play' | 'pause' | 'seek_backward' | 'seek_forward' | 'rate_change' | 'ended';

export interface EngagementEvent {
  eventId: string;
  lectureId: string;
  courseId: string;
  userId: string;
  type: EngagementEventType;
  positionSec: number;
  /** For `seek_*`, where the student jumped from. */
  fromSec?: number;
  rate?: number;
  at: string;
}

export interface HeatmapBucket {
  startSec: number;
  endSec: number;
  plays: number;
  pauses: number;
  rewinds: number;
  skips: number;
  distinctStudents: number;
  /** 0..1, normalised revisit intensity used for the timeline overlay. */
  intensity: number;
}

export interface LectureHeatmap {
  lectureId: string;
  courseId: string;
  bucketSec: number;
  durationSec: number;
  buckets: HeatmapBucket[];
  eventCount: number;
  distinctStudents: number;
  computedAt: string;
  /** Range the aggregate covers, for the dashboard's date filter. */
  windowStart?: string;
  windowEnd?: string;
}

/* ------------------------------------------------- goals & chain records */

export type GoalType = 'complete_lectures' | 'min_quiz_score';

export interface GoalTerms {
  type: GoalType;
  courseId: string;
  lectureIds: string[];
  quizIds: string[];
  /** For `min_quiz_score`, the percentage that must be reached. */
  minScorePct?: number;
  /** Attempts that qualify. Practice attempts never qualify. */
  maxQualifyingAttempts: number;
  deadline: string;
  /** Frozen quiz versions, so regeneration cannot move the goalposts. */
  quizVersions: Record<string, number>;
  proctoringRequired: boolean;
  scoringRulesVersion: number;
  /** Where a forfeited stake goes. */
  forfeitDestination: string;
  refundBps: number;
}

export type GoalChainStatus =
  | 'draft'
  | 'awaiting_approval'
  | 'submitted'
  | 'active'
  | 'settling'
  | 'settled'
  | 'failed'
  | 'cancelled';

export type SettlementOutcome = 'achieved' | 'missed' | 'partial' | 'void';

export interface Goal {
  goalId: string;
  userId: string;
  courseId: string;
  walletAddress: string;
  terms: GoalTerms;
  /** keccak256 of the canonical terms JSON; also stored on chain. */
  termsHash: string;
  stake: { token: string; amount: string; symbol: string; decimals: number };
  chainStatus: GoalChainStatus;
  chainId: number;
  contractAddress?: string;
  /** On-chain goal handle returned by the contract. */
  onChainGoalId?: string;
  createTxHash?: string;
  settleTxHash?: string;
  settlement?: {
    outcome: SettlementOutcome;
    evaluatedAt: string;
    evidence: Record<string, unknown>;
    /** Set when an attempt is flagged but not yet reviewed: settlement waits
     *  rather than silently releasing or forfeiting the stake. */
    blockedBy?: 'pending_proctoring_review';
    payoutBps?: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ChainTransaction {
  txHash: string;
  goalId: string;
  kind: 'approve' | 'create' | 'settle';
  status: 'pending' | 'confirmed' | 'reverted';
  chainId: number;
  blockNumber?: number;
  /** Demo mode records a simulated hash and flags it as such. */
  simulated: boolean;
  createdAt: string;
  confirmedAt?: string;
}

/* ----------------------------------------------------------- gamification */

export type PointsRuleId =
  | 'daily_checkin'
  | 'lecture_completion'
  | 'first_qualifying_quiz'
  | 'strong_quiz_performance'
  | 'peer_explanation_approved';

export interface PointsEvent {
  eventId: string;
  userId: string;
  rule: PointsRuleId;
  points: number;
  /** Deterministic; a repeat of the same action writes the same key and is
   *  rejected by a conditional put. */
  idempotencyKey: string;
  courseId?: string;
  lectureId?: string;
  at: string;
  localDate: string;
}

export interface Streak {
  userId: string;
  current: number;
  longest: number;
  lastQualifyingLocalDate?: string;
  updatedAt: string;
}

export interface Achievement {
  userId: string;
  code: 'first_lecture' | 'seven_day_streak' | 'first_approved_explanation' | 'first_goal_settled';
  earnedAt: string;
}

export interface LeaderboardEntry {
  userId: string;
  displayName: string;
  points: number;
  rank: number;
  streak: number;
  /** Tie-break inputs, exposed so the rule is inspectable. */
  tieBreak: { earliestPointsAt: string };
  visible: boolean;
}

export interface LeaderboardSnapshot {
  snapshotId: string;
  scope: 'global' | 'course';
  courseId?: string;
  period: 'weekly' | 'all_time';
  periodStart?: string;
  entries: LeaderboardEntry[];
  computedAt: string;
}

/* --------------------------------------------------------- peer teaching */

export type PeerStatus = 'pending' | 'approved' | 'rejected';

export interface PeerExplanation {
  explanationId: string;
  lectureId: string;
  courseId: string;
  userId: string;
  topic: string;
  questionId?: string;
  assetKey?: string;
  durationSec?: number;
  transcript?: string;
  status: PeerStatus;
  reviewerId?: string;
  reviewFeedback?: string;
  helpfulVotes: number;
  reports: number;
  createdAt: string;
  reviewedAt?: string;
}

/* ------------------------------------------------- confusion & insights */

export interface ConfusionCluster {
  clusterId: string;
  lectureId: string;
  courseId: string;
  summary: string;
  distinctStudents: number;
  messageCount: number;
  /** Anonymised representative questions. No user identifiers. */
  samples: string[];
  locationRef?: SourceRef;
  proposedClarification: string;
  status: 'new' | 'approved' | 'dismissed';
  approvedBy?: string;
  windowStart: string;
  windowEnd: string;
  computedAt: string;
}

export interface Clarification {
  clarificationId: string;
  clusterId: string;
  lectureId: string;
  courseId: string;
  body: string;
  locationRef?: SourceRef;
  publishedBy: string;
  publishedAt: string;
}

/* ------------------------------------------------------------ proctoring */

export type IntegritySignalType =
  | 'no_face' | 'multiple_faces' | 'tab_switch' | 'camera_lost' | 'permission_revoked';

export interface IntegritySignal {
  type: IntegritySignalType;
  atMs: number;
  durationMs?: number;
  detail?: string;
  /** Confidence from the vision provider, when one produced the signal. */
  confidence?: number;
  source: 'client' | 'vision';
}

export interface ProctoringConsent {
  grantedAt: string;
  policyVersion: string;
  retentionDays: number;
  /** What the student was told at consent time, stored verbatim. */
  disclosure: string;
}

export interface ProctoringSession {
  sessionId: string;
  attemptId: string;
  userId: string;
  courseId: string;
  lectureId: string;
  consent?: ProctoringConsent;
  status: 'consent_pending' | 'device_check' | 'recording' | 'completed' | 'aborted' | 'deleted';
  recordingKeys: string[];
  frameKeys: string[];
  signals: IntegritySignal[];
  flagged: boolean;
  reviewedBy?: string;
  reviewOutcome?: 'no_concern' | 'concern' | 'inconclusive';
  reviewNote?: string;
  reviewedAt?: string;
  startedAt: string;
  endedAt?: string;
  /** Recordings are deleted by the retention job on or after this instant. */
  deleteAfter: string;
  deletedAt?: string;
  /** True in demo mode: no camera was ever opened. */
  simulated: boolean;
}

/* --------------------------------------------- translations & audio */

export interface TranslationRecord {
  translationId: string;
  sourceKind: 'notes' | 'quiz' | 'outline';
  sourceId: string;
  sourceVersion: number;
  targetLanguage: LanguageCode;
  payload: unknown;
  glossaryApplied: string[];
  createdAt: string;
  origin: ProviderOrigin;
}

export interface AudioAsset {
  audioId: string;
  noteId: string;
  noteVersion: number;
  language: LanguageCode;
  voice: string;
  key: string;
  durationSec?: number;
  /** Section offsets so the player can jump between note sections. */
  marks: { sectionId: string; startSec: number }[];
  createdAt: string;
  origin: ProviderOrigin;
}

/* ------------------------------------------- notifications & audit trail */

export interface Notification {
  notificationId: string;
  userId: string;
  kind: 'streak_reminder' | 'goal_deadline' | 'processing' | 'moderation' | 'insight' | 'system';
  title: string;
  body: string;
  href?: string;
  read: boolean;
  createdAt: string;
}

export interface AuditEvent {
  auditId: string;
  actorId: string;
  action: string;
  resource: string;
  /** Minimised: identifiers and outcome only, never user content. */
  detail?: Record<string, string | number | boolean>;
  at: string;
  requestId?: string;
}
