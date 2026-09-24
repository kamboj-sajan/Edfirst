/**
 * Request validation schemas.
 *
 * Every mutating API route validates its body against one of these before any
 * work happens. Note what is deliberately absent: no schema accepts a `userId`.
 * Identity is derived from the verified token, never from the request body.
 */
import { z } from 'zod';

export const roleSchema = z.enum(['student', 'instructor', 'admin']);
export const languageSchema = z.string().min(2).max(12);
export const visibilitySchema = z.enum(['private', 'enrolled', 'public']);
export const proctoringPolicySchema = z.enum(['required', 'optional', 'disabled']);
export const sourceTypeSchema = z.enum(['pdf', 'video', 'text']);

const iso = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/));

/* ------------------------------------------------------------------ auth */

export const signUpSchema = z.object({
  email: z.email(),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  displayName: z.string().min(2).max(60),
  role: roleSchema.optional(),
});

export const signInSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(200),
});

export const verifySchema = z.object({ email: z.email(), code: z.string().min(4).max(12) });
export const forgotPasswordSchema = z.object({ email: z.email() });
export const resetPasswordSchema = z.object({
  email: z.email(), code: z.string().min(4).max(12), password: z.string().min(10).max(200),
});

export const onboardingSchema = z.object({
  displayName: z.string().min(2).max(60),
  preferredLanguage: languageSchema,
  timezone: z.string().min(3).max(64),
  interests: z.array(z.string().min(1).max(40)).max(12).default([]),
});

export const profileUpdateSchema = z.object({
  displayName: z.string().min(2).max(60).optional(),
  preferredLanguage: languageSchema.optional(),
  timezone: z.string().min(3).max(64).optional(),
  interests: z.array(z.string().min(1).max(40)).max(12).optional(),
  leaderboardVisible: z.boolean().optional(),
});

export const walletLinkSchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Not an EVM address'),
  signature: z.string().min(10),
  nonce: z.string().min(8),
});

/* --------------------------------------------------------------- courses */

export const createCourseSchema = z.object({
  title: z.string().min(2).max(120),
  description: z.string().max(2000).default(''),
  visibility: visibilitySchema.default('private'),
  language: languageSchema.default('en'),
  proctoringPolicy: proctoringPolicySchema.optional(),
  tags: z.array(z.string().min(1).max(30)).max(10).default([]),
  personal: z.boolean().default(false),
});

/**
 * An update carries only the fields it changes.
 *
 * This cannot be `createCourseSchema.partial()`: `.partial()` makes a key
 * optional but does not remove its `.default()`, so an absent key still parses
 * to its default. The route spreads the parsed body over the stored course, so
 * a PATCH that set only the proctoring policy also reset `visibility` to
 * `private` — silently revoking access for every enrolled student — and emptied
 * the description and tags.
 */
export const updateCourseSchema = z.object({
  title: z.string().min(2).max(120).optional(),
  description: z.string().max(2000).optional(),
  visibility: visibilitySchema.optional(),
  language: languageSchema.optional(),
  proctoringPolicy: proctoringPolicySchema.optional(),
  tags: z.array(z.string().min(1).max(30)).max(10).optional(),
  personal: z.boolean().optional(),
});

export const enrollSchema = z.object({ courseId: z.string().min(3) });

/* -------------------------------------------------------------- uploads */

export const createUploadSchema = z.object({
  courseId: z.string().min(3),
  title: z.string().min(2).max(160),
  description: z.string().max(2000).default(''),
  sourceLanguage: languageSchema.default('en'),
  sourceType: sourceTypeSchema,
  fileName: z.string().min(1).max(260),
  contentType: z.string().min(3).max(120),
  bytes: z.number().int().positive(),
  /** Client-computed checksum; makes duplicate uploads resolve to one job. */
  checksum: z.string().min(8).max(128).optional(),
});

export const completeUploadSchema = z.object({
  lectureId: z.string().min(3),
  checksum: z.string().min(8).max(128).optional(),
});

export const createTextLectureSchema = z.object({
  courseId: z.string().min(3),
  title: z.string().min(2).max(160),
  description: z.string().max(2000).default(''),
  sourceLanguage: languageSchema.default('en'),
  body: z.string().min(40).max(200_000),
});

export const retryStageSchema = z.object({
  stage: z.enum([
    'extracting', 'analyzing_visuals', 'generating_outline',
    'generating_notes', 'generating_quiz', 'indexing',
  ]),
});

/* ------------------------------------------------------- notes & outline */

export const outlineSectionSchema: z.ZodType<{
  sectionId: string; title: string; level: 1 | 2;
  page?: number; pageEnd?: number; timeStartSec?: number; timeEndSec?: number;
  children?: unknown[];
}> = z.lazy(() => z.object({
  sectionId: z.string().min(1),
  title: z.string().min(1).max(200),
  level: z.union([z.literal(1), z.literal(2)]),
  page: z.number().int().positive().optional(),
  pageEnd: z.number().int().positive().optional(),
  timeStartSec: z.number().nonnegative().optional(),
  timeEndSec: z.number().nonnegative().optional(),
  children: z.array(outlineSectionSchema).optional(),
})) as never;

export const updateOutlineSchema = z.object({
  sections: z.array(outlineSectionSchema).min(1).max(200),
});

export const updateNotesSchema = z.object({
  overview: z.string().max(4000).optional(),
  objectives: z.array(z.string().max(300)).max(20).optional(),
  takeaways: z.array(z.string().max(300)).max(20).optional(),
  revisionSummary: z.string().max(4000).optional(),
  sections: z.array(z.object({
    sectionId: z.string().min(1),
    heading: z.string().min(1).max(200),
    body: z.string().max(20000),
  })).max(100).optional(),
  publish: z.boolean().default(false),
});

export const annotationSchema = z.object({
  lectureId: z.string().min(3),
  sectionId: z.string().min(1),
  kind: z.enum(['bookmark', 'note']),
  body: z.string().max(4000).optional(),
});

/* ------------------------------------------------------------------ quiz */

export const startAttemptSchema = z.object({
  quizId: z.string().min(3),
  mode: z.enum(['practice', 'qualifying']).default('practice'),
  goalId: z.string().min(3).optional(),
  proctoringSessionId: z.string().min(3).optional(),
});

export const saveAttemptSchema = z.object({
  responses: z.array(z.object({
    questionId: z.string().min(1),
    optionId: z.string().min(1).optional(),
    text: z.string().max(4000).optional(),
    timeSpentMs: z.number().int().nonnegative().max(86_400_000).default(0),
  })).max(200),
});

export const submitAttemptSchema = saveAttemptSchema.extend({
  /** Client-generated; a repeat submission of the same attempt is ignored. */
  submissionId: z.string().min(8).max(64),
});

export const gradeReviewSchema = z.object({
  questionId: z.string().min(1),
  awarded: z.number().min(0).max(100),
  feedback: z.string().max(2000).optional(),
});

/* ----------------------------------------------------------------- tutor */

export const tutorMessageSchema = z.object({
  courseId: z.string().min(3),
  lectureId: z.string().min(3).optional(),
  conversationId: z.string().min(3).optional(),
  message: z.string().min(1).max(2000),
  language: languageSchema.optional(),
});

/* -------------------------------------------------------------- progress */

export const progressSchema = z.object({
  lectureId: z.string().min(3),
  /** Distinct seconds watched since the last report, not wall-clock time. */
  watchedDeltaSec: z.number().min(0).max(7200).optional(),
  pagesViewed: z.array(z.number().int().positive()).max(2000).optional(),
});

export const engagementBatchSchema = z.object({
  lectureId: z.string().min(3),
  events: z.array(z.object({
    type: z.enum(['play', 'pause', 'seek_backward', 'seek_forward', 'rate_change', 'ended']),
    positionSec: z.number().min(0).max(86_400),
    fromSec: z.number().min(0).max(86_400).optional(),
    rate: z.number().min(0.25).max(4).optional(),
    at: iso,
  })).min(1).max(200),
});

/* ----------------------------------------------------------------- goals */

export const createGoalSchema = z.object({
  courseId: z.string().min(3),
  type: z.enum(['complete_lectures', 'min_quiz_score']),
  lectureIds: z.array(z.string().min(3)).min(1).max(50),
  minScorePct: z.number().min(1).max(100).optional(),
  deadline: iso,
  stakeAmount: z.string().regex(/^\d+$/, 'Amount must be an integer in the token base unit'),
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  maxQualifyingAttempts: z.number().int().min(1).max(10).default(3),
});

export const recordGoalTxSchema = z.object({
  txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
  onChainGoalId: z.string().min(1).max(80).optional(),
  kind: z.enum(['approve', 'create']).default('create'),
});

export const settleGoalSchema = z.object({
  /** Guards against a replayed settlement request. */
  idempotencyKey: z.string().min(8).max(64),
});

/* ---------------------------------------------------------- peer teaching */

export const createPeerExplanationSchema = z.object({
  lectureId: z.string().min(3),
  topic: z.string().min(2).max(120),
  questionId: z.string().min(1).optional(),
  contentType: z.string().min(3).max(120),
  bytes: z.number().int().positive(),
  durationSec: z.number().min(5).max(600),
});

export const moderatePeerSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  feedback: z.string().max(2000).optional(),
});

export const peerFeedbackSchema = z.object({ helpful: z.boolean().optional(), report: z.boolean().optional() });

/* ------------------------------------------------------------- insights */

export const approveClarificationSchema = z.object({
  clusterId: z.string().min(3),
  body: z.string().min(10).max(4000),
  publish: z.boolean().default(true),
});

/* ----------------------------------------------------------- proctoring */

export const startProctoringSchema = z.object({
  lectureId: z.string().min(3),
  quizId: z.string().min(3),
  goalId: z.string().min(3).optional(),
});

export const proctoringConsentSchema = z.object({
  /** Must be true. The server refuses to create a recording without it. */
  consentGranted: z.literal(true),
  deviceCheckPassed: z.boolean(),
  policyVersion: z.string().min(1).max(40),
});

export const proctoringSignalSchema = z.object({
  signals: z.array(z.object({
    type: z.enum(['no_face', 'multiple_faces', 'tab_switch', 'camera_lost', 'permission_revoked']),
    atMs: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative().optional(),
    detail: z.string().max(200).optional(),
  })).min(1).max(100),
});

export const proctoringUploadSchema = z.object({
  kind: z.enum(['segment', 'frame']),
  contentType: z.string().min(3).max(120),
  bytes: z.number().int().positive(),
  sequence: z.number().int().nonnegative(),
});

export const proctoringReviewSchema = z.object({
  outcome: z.enum(['no_concern', 'concern', 'inconclusive']),
  note: z.string().max(2000).optional(),
});

/* --------------------------------------------------- translation & audio */

export const translateSchema = z.object({
  kind: z.enum(['notes', 'quiz', 'outline']),
  lectureId: z.string().min(3),
  targetLanguage: languageSchema,
});

export const audioSchema = z.object({
  lectureId: z.string().min(3),
  language: languageSchema.optional(),
  voice: z.string().max(40).optional(),
});

/* ------------------------------------------------- admin & notifications */

export const adminSettingsSchema = z.object({
  proctoringPolicy: proctoringPolicySchema.optional(),
  registrationOpen: z.boolean().optional(),
  maintenanceNote: z.string().max(500).optional(),
});

export const notificationReadSchema = z.object({ ids: z.array(z.string().min(3)).max(200) });

export const paginationSchema = z.object({
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type CreateCourseInput = z.infer<typeof createCourseSchema>;
export type CreateUploadInput = z.infer<typeof createUploadSchema>;
export type TutorMessageInput = z.infer<typeof tutorMessageSchema>;
export type CreateGoalInput = z.infer<typeof createGoalSchema>;
export type EngagementBatchInput = z.infer<typeof engagementBatchSchema>;
