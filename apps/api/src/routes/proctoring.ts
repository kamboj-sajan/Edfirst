/**
 * Webcam proctoring endpoints.
 *
 * Consent gates everything: no upload URL is issued before it exists, and the
 * disclosure a student agreed to is stored verbatim with the session.
 */
import { Router } from 'express';
import {
  proctoringConsentSchema, proctoringReviewSchema, proctoringSignalSchema,
  proctoringUploadSchema, startProctoringSchema, uploadConfig,
} from '@edfirst/core';
import {
  body, forbidden, handler, notFound, param, rateLimit, requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { providers } from '../services/providers.js';
import { requireInstructor, requireLectureRead } from '../services/access.js';
import {
  addSignals, analyzeFrames, announceQualifyingAttempt, disclosure, effectivePolicy,
  endSession, grantConsent, liveView, recordingUploadUrl, review, startSession,
} from '../services/proctoring.js';

export function proctoringRoutes(): Router {
  const router = Router();
  const repos = repositories();

  /** What the student is told before anything is recorded. */
  router.get('/disclosure', requireAuth, handler(async (req, res) => {
    const courseId = req.query.courseId ? String(req.query.courseId) : undefined;
    const course = courseId ? await repos.getCourse(courseId) : undefined;
    res.json({
      ...disclosure(),
      policy: await effectivePolicy(course?.proctoringPolicy ?? 'optional'),
      neverUsedFor: [
        'Changing your score. Scoring comes from your answers alone.',
        'Training any model.',
        'Course analytics or the AI tutor.',
      ],
    });
  }));

  router.post('/sessions', requireAuth, validate(startProctoringSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof startProctoringSchema>>(req);
    const { lecture, course } = await requireLectureRead(req.principal!, input.lectureId);

    const policy = await effectivePolicy(course.proctoringPolicy);
    if (policy === 'disabled') throw forbidden('Proctoring is disabled for this course.');

    // The attempt is created first so the recording is bound to it.
    const session = await startSession({
      principal: req.principal!,
      courseId: course.courseId,
      lectureId: lecture.lectureId,
      attemptId: input.goalId ? `pending:${input.goalId}` : `pending:${lecture.lectureId}`,
    });

    res.status(201).json({ session, disclosure: disclosure(), policy });
  }));

  router.post('/sessions/:sessionId/consent', requireAuth, validate(proctoringConsentSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof proctoringConsentSchema>>(req);
    const session = await grantConsent(
      req.principal!, param(req, 'sessionId'), input.deviceCheckPassed, input.policyVersion,
    );
    res.json({ session });
  }));

  router.post('/sessions/:sessionId/attempt', requireAuth, handler(async (req, res) => {
    const attemptId = String((req.body as { attemptId?: string })?.attemptId ?? '');
    const session = await repos.getProctoring(param(req, 'sessionId'));
    if (!session) throw notFound('That proctoring session does not exist.');
    if (session.userId !== req.principal!.userId) throw forbidden('That session belongs to someone else.');
    const attempt = await repos.getAttempt(req.principal!.userId, attemptId);
    if (!attempt) throw notFound('That attempt does not exist.');

    await repos.saveProctoring({ ...session, attemptId });
    await repos.saveAttempt({ ...attempt, proctoringSessionId: session.sessionId });
    // The instructor is told once, when the attempt is linked — not on every
    // segment upload.
    await announceQualifyingAttempt(session.sessionId);
    res.json({ linked: true });
  }));

  /** Refused unless consent has already been recorded. */
  router.post('/sessions/:sessionId/upload', requireAuth, rateLimit('upload'), validate(proctoringUploadSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof proctoringUploadSchema>>(req);
    const result = await recordingUploadUrl({
      principal: req.principal!,
      sessionId: param(req, 'sessionId'),
      kind: input.kind,
      contentType: input.contentType,
      sequence: input.sequence,
    });
    res.json(result);
  }));

  router.post('/sessions/:sessionId/signals', requireAuth, validate(proctoringSignalSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof proctoringSignalSchema>>(req);
    const session = await addSignals(req.principal!, param(req, 'sessionId'), input.signals);
    res.json({
      flagged: session.flagged,
      signalCount: session.signals.length,
      // Said plainly, because a recording indicator that implies punishment is
      // worse than useless.
      note: 'Signals are routed to your instructor for review. They do not change your score.',
    });
  }));

  router.post('/sessions/:sessionId/end', requireAuth, handler(async (req, res) => {
    const session = await repos.getProctoring(param(req, 'sessionId'));
    if (!session) throw notFound('That proctoring session does not exist.');
    if (session.userId !== req.principal!.userId) throw forbidden('That session belongs to someone else.');

    await endSession(session.sessionId);
    const analyzed = await analyzeFrames(session.sessionId);
    res.json({ ended: true, flagged: analyzed?.flagged ?? session.flagged });
  }));

  /* --------------------------------------------------- instructor review */

  router.get('/review/:courseId', requireAuth, handler(async (req, res) => {
    await requireInstructor(req.principal!, param(req, 'courseId'));
    const sessions = await repos.listProctoringByCourse(param(req, 'courseId'));

    const rows = await Promise.all(sessions
      .filter((s) => s.flagged || s.reviewedAt)
      .map(async (s) => {
        const attempt = await repos.findAttempt(s.attemptId);
        const student = await repos.getUser(s.userId);
        const lecture = await repos.getLecture(s.lectureId);
        return {
          session: { ...s, recordingKeys: undefined, frameKeys: undefined },
          mediaAvailable: s.status !== 'deleted' && (s.recordingKeys.length > 0 || s.frameKeys.length > 0),
          student: { userId: s.userId, displayName: student?.displayName ?? 'Learner' },
          lecture: lecture ? { lectureId: lecture.lectureId, title: lecture.title } : undefined,
          attempt: attempt ? {
            attemptId: attempt.attemptId,
            submittedAt: attempt.submittedAt,
            scorePct: attempt.maxScore ? Math.round(((attempt.score ?? 0) / attempt.maxScore) * 1000) / 10 : undefined,
            reviewState: attempt.reviewState,
          } : undefined,
        };
      }));

    res.json({ sessions: rows, retentionDays: disclosure().retentionDays });
  }));

  /** Media for one flagged session. Instructors of the course, and admins. */
  router.get('/review/session/:sessionId/media', requireAuth, handler(async (req, res) => {
    const session = await repos.getProctoring(param(req, 'sessionId'));
    if (!session) throw notFound('That proctoring session does not exist.');
    await requireInstructor(req.principal!, session.courseId);
    if (session.status === 'deleted') {
      return res.json({
        deleted: true, deletedAt: session.deletedAt,
        note: `This recording was deleted under the ${session.consent?.retentionDays ?? disclosure().retentionDays}-day retention policy.`,
      });
    }

    const storage = providers().storage;
    const sign = async (key: string) => (await storage.createDownloadUrl(key, uploadConfig.signedUrlTtlSec)).url;
    res.json({
      deleted: false,
      simulated: session.simulated,
      recordings: await Promise.all(session.recordingKeys.map(sign)),
      frames: await Promise.all(session.frameKeys.map(sign)),
      signals: session.signals,
      consent: session.consent,
      deleteAfter: session.deleteAfter,
    });
  }));

  /** Near-live view of an attempt in progress. Instructors of the course only. */
  router.get('/review/session/:sessionId/live', requireAuth, handler(async (req, res) => {
    res.json(await liveView(req.principal!, param(req, 'sessionId')));
  }));

  router.post('/review/session/:sessionId', requireAuth, validate(proctoringReviewSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof proctoringReviewSchema>>(req);
    const session = await repos.getProctoring(param(req, 'sessionId'));
    if (!session) throw notFound('That proctoring session does not exist.');
    await requireInstructor(req.principal!, session.courseId);

    const reviewed = await review(req.principal!, session.sessionId, input.outcome, input.note);
    res.json({
      session: { ...reviewed, recordingKeys: undefined, frameKeys: undefined },
      note: 'The attempt’s score is unchanged. This decision only affects whether the attempt counts toward a staked commitment.',
    });
  }));

  return router;
}
