/**
 * Types shared with the backend.
 *
 * These are *type-only* re-exports. The shared package reaches for Node APIs at
 * runtime, so importing it as a value would pull `node:crypto` into the browser
 * bundle. `import type` is erased at compile time, which gives the client the
 * same definitions with nothing shipped.
 */
export type {
  Achievement, AgentStep, Annotation, Attempt, AttemptResponse, AudioAsset, ChainTransaction,
  Chunk, Citation, Clarification, ConfusionCluster, Course, EngagementEvent,
  EngagementEventType, Enrollment, Goal, GoalTerms, HeatmapBucket, IntegritySignal,
  LanguageCode, LeaderboardEntry, LeaderboardSnapshot, Lecture, LectureHeatmap,
  LectureProgress, LectureStatus, Notes, NoteSection, Notification, Outline,
  OutlineSection, PeerExplanation, PointsEvent, ProcessingJob, ProctoringSession,
  ProctoringPolicy, PublicQuestion, Question, Quiz, Role, SourceRef, StageState,
  Streak, StructuredTable, TutorConversation, TutorMessage, UserProfile,
  VisualAnalysis,
} from '@edfirst/core';

import type {
  Attempt, Course, Goal, HeatmapBucket, Lecture, LectureHeatmap,
  LectureProgress, Notification, ProcessingJob, Question, SourceRef, TutorMessage,
  UserProfile,
} from '@edfirst/core';

/** Runtime configuration the API publishes to the browser. */
export interface PublicConfig {
  productName: string;
  tagline: string;
  mode: 'demo' | 'connected';
  /** Which sign-in the server expects, and the issuer's public key if any. */
  auth?: { provider: 'local' | 'oidc'; publishableKey?: string };
  languages: { code: string; label: string; nativeLabel: string }[];
  upload: {
    maxPdfBytes: number; maxVideoBytes: number;
    allowedPdfTypes: string[]; allowedVideoTypes: string[];
  };
  analytics: { engagementBatchSize: number; engagementFlushMs: number };
  proctoring: {
    platformPolicy: 'required' | 'optional' | 'disabled';
    retentionDays: number; policyVersion: string;
    frameIntervalMs: number; segmentSeconds: number;
  };
  chain: {
    chainId: number; chainName: string; rpcUrl: string; explorerUrl: string;
    nativeCurrency: { name: string; symbol: string; decimals: number };
    faucetUrl: string; contractAddress: string;
    stakeTokenSymbol: string; stakeTokenDecimals: number;
    minStakeWei: string; maxStakeWei: string; missedRefundBps: number;
    enabled: boolean;
  };
}

export interface SessionResponse {
  profile: UserProfile;
  session?: { token: string; expiresAt: string };
  verificationRequired?: boolean;
}

export interface MeResponse {
  profile: UserProfile;
  streak?: { current: number; longest: number; lastQualifyingLocalDate?: string };
  achievements: { code: string; earnedAt: string }[];
  points: number;
}

export interface CourseSummary extends Course {
  lectureCount: number;
  readyCount: number;
  completedCount: number;
  completionPct: number;
  lastActivityAt?: string;
}

export interface CourseDetail {
  course: Course;
  enrolled: boolean;
  isInstructor: boolean;
  memberCount: number;
  lectures: (Lecture & { progress?: LectureProgress })[];
}

export interface DashboardResponse {
  profile: UserProfile;
  points: number;
  streak: { current: number; longest: number; lastQualifyingLocalDate?: string };
  achievements: { code: string; earnedAt: string }[];
  continueLearning: { lecture: Lecture; course: Course; progress: LectureProgress }[];
  recentCourses: Course[];
  quizPerformance: {
    attempts: number;
    averageScorePct?: number;
    recent: { attemptId: string; lectureId: string; submittedAt?: string; scorePct: number }[];
  };
  activityByDay: { date: string; points: number }[];
  goals: Goal[];
  upcomingDeadlines: { goalId: string; deadline: string; courseId: string }[];
  notifications: Notification[];
  reviewQueue: { lectureId: string; topic: string; dueAt: string }[];
  isNewUser: boolean;
}

export interface LectureDetail {
  lecture: Lecture;
  course: Course;
  isInstructor: boolean;
  outline?: import('@edfirst/core').Outline;
  notes?: import('@edfirst/core').Notes;
  quiz?: { quizId: string; version: number; questionCount: number; published: boolean };
  job?: ProcessingJob;
  progress?: LectureProgress;
  clarifications: import('@edfirst/core').Clarification[];
}

export interface SourceResponse {
  url: string;
  expiresAt: string;
  contentType?: string;
  sourceType: 'pdf' | 'video' | 'text';
  durationSec?: number;
  pageCount?: number;
}

export interface ExtractionResponse {
  tables: import('@edfirst/core').StructuredTable[];
  visuals: import('@edfirst/core').VisualAnalysis[];
  pageCount?: number;
  durationSec?: number;
  transcript?: { startSec: number; endSec: number; text: string }[];
  origin: { mode: 'demo' | 'connected'; provider: string; model?: string };
}

export interface TutorAskResponse {
  conversationId: string;
  question: TutorMessage;
  answer: TutorMessage;
  suggestions: string[];
}

export interface AttemptStartResponse {
  attempt: Attempt;
  lecture: { lectureId: string; title: string; sourceType: string };
  questions: Question[];
}

export interface AttemptResultResponse {
  attempt: Attempt;
  duplicate?: boolean;
  pointsAwarded?: number;
  scorePct?: number;
  questions?: (Question & { response?: import('@edfirst/core').AttemptResponse })[];
  peerExplanations?: { explanationId: string; topic: string; transcript?: string; durationSec?: number }[];
  invitedToExplain?: boolean;
  passedThreshold?: boolean;
}

export interface GoalView extends Goal {
  evaluation: {
    outcome: 'achieved' | 'missed' | 'partial' | 'void';
    blockedBy?: 'pending_proctoring_review';
    payoutBps: number;
    evidence: Record<string, unknown>;
    reasons: string[];
  };
  progressPct: number;
  transactions?: import('@edfirst/core').ChainTransaction[];
}

export interface AnalyticsLectureResponse {
  lecture: Lecture;
  heatmap?: LectureHeatmap;
  hotspots: HeatmapBucket[];
  questions: QuestionAnalyticsRow[];
  questionsComputedAt?: string;
  cohort: { userId: string; plays: number; pauses: number; rewinds: number; lastSeen: string }[];
  insights: import('@edfirst/core').ConfusionCluster[];
  minDistinctStudents: number;
}

export interface QuestionAnalyticsRow {
  questionId: string;
  text: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  attempts: number;
  correct: number;
  failRatePct: number;
  avgTimeMs: number;
  topIncorrectOption?: { optionId: string; text: string; count: number };
  sourceRef: SourceRef;
}

export interface ProctoringReviewRow {
  session: import('@edfirst/core').ProctoringSession;
  mediaAvailable: boolean;
  student: { userId: string; displayName: string };
  lecture?: { lectureId: string; title: string };
  attempt?: {
    attemptId: string; submittedAt?: string; scorePct?: number;
    reviewState?: string;
  };
}
