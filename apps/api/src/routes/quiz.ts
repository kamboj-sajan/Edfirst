/**
 * Quiz attempts.
 *
 * Grading happens here, on the server, against a quiz version frozen at the
 * start of the attempt. The answer key never leaves this process before a
 * submission is recorded, and re-submitting the same attempt returns the
 * original result rather than grading twice.
 */
import { Router } from 'express';
import {
  attemptScorePct, completionRules, gradeAttempt, gradeReviewSchema, newId,
  peerTeachingInviteScorePct, redactQuestion, saveAttemptSchema, startAttemptSchema,
  submitAttemptSchema, type Attempt, type Quiz,
} from '@edfirst/core';
import {
  badRequest, body, conflict, forbidden, handler, notFound, param, rateLimit,
  requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { requireInstructor, requireLectureRead } from '../services/access.js';
import { applyProgress, award, queueWeakTopics, recordActivity } from '../services/gamification.js';
import { effectivePolicy } from '../services/proctoring.js';
import { recomputeQuestionAnalytics } from '../services/analytics.js';
import { notify } from '../services/notifications.js';

export function quizRoutes(): Router {
  const router = Router();
  const repos = repositories();

  /** The quiz as a student may see it before submitting: no answers. */
  router.get('/lecture/:lectureId', requireAuth, handler(async (req, res) => {
    const { lecture, course } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    const quiz = await repos.latestQuiz(lecture.lectureId);
    if (!quiz) throw notFound('This lecture has no quiz yet.');

    const policy = await effectivePolicy(course.proctoringPolicy);
    res.json({
      quizId: quiz.quizId,
      version: quiz.version,
      language: quiz.language,
      questionCount: quiz.questions.length,
      topics: [...new Set(quiz.questions.map((q) => q.topic))],
      // Disclosed before the attempt begins, not after.
      proctoring: { policy, appliesTo: 'attempts tied to a staked commitment' },
    });
  }));

  router.post('/attempts', requireAuth, rateLimit('default'), validate(startAttemptSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof startAttemptSchema>>(req);
    const quiz = await findQuiz(input.quizId);
    const { lecture, course } = await requireLectureRead(req.principal!, quiz.lectureId);

    if (input.mode === 'qualifying' && input.goalId) {
      const goal = await repos.getGoal(req.principal!.userId, input.goalId);
      if (!goal) throw notFound('That commitment does not exist.');
      if (goal.terms.quizVersions[quiz.quizId] !== undefined && goal.terms.quizVersions[quiz.quizId] !== quiz.version) {
        throw conflict('This quiz has been regenerated since you staked. Your commitment is locked to the earlier version.');
      }
      const used = (await repos.listAttemptsByUser(req.principal!.userId))
        .filter((a) => a.goalId === input.goalId && a.quizId === quiz.quizId && a.submittedAt).length;
      if (used >= goal.terms.maxQualifyingAttempts) {
        throw forbidden(`You have used all ${goal.terms.maxQualifyingAttempts} qualifying attempts for this commitment.`);
      }
      if (goal.terms.proctoringRequired && !input.proctoringSessionId) {
        throw forbidden('This course requires webcam proctoring for attempts tied to a commitment. Start a proctoring session first.');
      }
    }

    const attempt: Attempt = {
      attemptId: newId('att'),
      quizId: quiz.quizId,
      lectureId: quiz.lectureId,
      courseId: course.courseId,
      userId: req.principal!.userId,
      mode: input.mode,
      // Frozen here: regenerating the quiz cannot change this attempt.
      quizVersion: quiz.version,
      scoringRulesVersion: 1,
      startedAt: new Date().toISOString(),
      responses: [],
      goalId: input.goalId,
      proctoringSessionId: input.proctoringSessionId,
      reviewState: input.proctoringSessionId ? 'pending' : 'not_required',
    };
    await repos.saveAttempt(attempt);

    res.status(201).json({
      attempt,
      lecture: { lectureId: lecture.lectureId, title: lecture.title, sourceType: lecture.sourceType },
      questions: quiz.questions.map(redactQuestion),
    });
  }));

  /** Autosave. In-progress responses survive a reload or a lost connection. */
  router.put('/attempts/:attemptId', requireAuth, validate(saveAttemptSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof saveAttemptSchema>>(req);
    const attempt = await loadOwnAttempt(req.principal!.userId, param(req, 'attemptId'));
    if (attempt.submittedAt) throw conflict('That attempt has already been submitted.');

    await repos.saveAttempt({
      ...attempt,
      responses: input.responses.map((r) => ({
        questionId: r.questionId, optionId: r.optionId, text: r.text, timeSpentMs: r.timeSpentMs,
      })),
    });
    res.json({ saved: true });
  }));

  router.post('/attempts/:attemptId/submit', requireAuth, rateLimit('default'), validate(submitAttemptSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof submitAttemptSchema>>(req);
    const attempt = await loadOwnAttempt(req.principal!.userId, param(req, 'attemptId'));

    // A repeated submission returns the original result; it never re-grades and
    // never awards points twice.
    if (attempt.submittedAt) {
      return res.json({ attempt, duplicate: true, ...(await resultPayload(attempt)) });
    }

    const quiz = await repos.getQuizByVersion(attempt.lectureId, attempt.quizVersion);
    if (!quiz) throw notFound('The version of this quiz you started is no longer available.');

    const graded = gradeAttempt(quiz, input.responses.map((r) => ({
      questionId: r.questionId, optionId: r.optionId, text: r.text, timeSpentMs: r.timeSpentMs,
    })));

    const submitted: Attempt = {
      ...attempt,
      submittedAt: new Date().toISOString(),
      responses: graded.responses,
      score: graded.score,
      maxScore: graded.maxScore,
      topicBreakdown: graded.topicBreakdown,
      reviewState: attempt.proctoringSessionId
        ? (attempt.flagged ? 'pending' : 'reviewed')
        : 'not_required',
    };
    await repos.saveAttempt(submitted);

    const profile = await repos.getUser(req.principal!.userId);
    let pointsAwarded = 0;
    if (profile) {
      if (attempt.mode === 'qualifying') {
        pointsAwarded += await award(profile, {
          rule: 'first_qualifying_quiz', courseId: attempt.courseId,
          lectureId: attempt.lectureId, quizId: attempt.quizId,
        });
      }
      pointsAwarded += await award(profile, {
        rule: 'strong_quiz_performance', courseId: attempt.courseId,
        lectureId: attempt.lectureId, quizId: attempt.quizId, scorePct: graded.scorePct,
      });
      await recordActivity(profile, 'quiz_submitted');

      const lecture = await repos.getLecture(attempt.lectureId);
      if (lecture) await applyProgress(profile, lecture, {});
    }

    await queueWeakTopics(req.principal!.userId, attempt.lectureId, submitted, graded.topicBreakdown);
    await recomputeQuestionAnalytics(attempt.lectureId);

    if (graded.needsReview) {
      const course = await repos.getCourse(attempt.courseId);
      if (course) {
        await notify(course.ownerId, {
          kind: 'moderation',
          title: 'A short answer needs review',
          body: 'An answer scored in the uncertain band and is waiting for a human decision.',
          href: `/instructor/reviews?lectureId=${attempt.lectureId}`,
        });
      }
    }

    res.json({
      attempt: submitted,
      duplicate: false,
      pointsAwarded,
      ...(await resultPayload(submitted)),
      invitedToExplain: graded.scorePct >= peerTeachingInviteScorePct,
      passedThreshold: graded.scorePct >= completionRules.quizScorePct,
    });
  }));

  /** Results, with explanations and source links — only after submission. */
  router.get('/attempts/:attemptId', requireAuth, handler(async (req, res) => {
    const attempt = await loadOwnAttempt(req.principal!.userId, param(req, 'attemptId'));
    res.json({ attempt, ...(await resultPayload(attempt)) });
  }));

  router.get('/attempts', requireAuth, handler(async (req, res) => {
    const attempts = await repos.listAttemptsByUser(req.principal!.userId);
    res.json({
      attempts: attempts
        .filter((a) => !req.query.lectureId || a.lectureId === req.query.lectureId)
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
    });
  }));

  /** Instructor override for a rubric answer the grader was unsure about. */
  router.post('/attempts/:attemptId/review', requireAuth, validate(gradeReviewSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof gradeReviewSchema>>(req);
    const attempt = await repos.findAttempt(param(req, 'attemptId'));
    if (!attempt) throw notFound('That attempt does not exist.');
    await requireInstructor(req.principal!, attempt.courseId);

    const responses = attempt.responses.map((r) => r.questionId === input.questionId
      ? { ...r, awarded: input.awarded, needsReview: false, feedback: input.feedback ?? r.feedback, correct: input.awarded >= (r.maxScore ?? 1) * 0.8 }
      : r);
    const score = responses.reduce((sum, r) => sum + (r.awarded ?? 0), 0);

    const next: Attempt = { ...attempt, responses, score: Math.round(score * 100) / 100 };
    await repos.saveAttempt(next);
    await recomputeQuestionAnalytics(attempt.lectureId);
    res.json({ attempt: next, scorePct: attemptScorePct(next) });
  }));

  /* ------------------------------------------------------------ helpers */

  async function findQuiz(quizId: string): Promise<Quiz> {
    const quiz = await repos.findQuizById(quizId);
    if (!quiz) throw notFound('That quiz does not exist.');
    return quiz;
  }

  async function loadOwnAttempt(userId: string, attemptId: string): Promise<Attempt> {
    const attempt = await repos.getAttempt(userId, attemptId);
    if (!attempt) throw notFound('That attempt does not exist.');
    if (attempt.userId !== userId) throw forbidden('That attempt belongs to someone else.');
    return attempt;
  }

  /** Explanations and answers are attached only once an attempt is graded. */
  async function resultPayload(attempt: Attempt): Promise<{
    questions?: unknown[]; scorePct?: number; peerExplanations?: unknown[];
  }> {
    if (!attempt.submittedAt) return {};
    const quiz = await repos.getQuizByVersion(attempt.lectureId, attempt.quizVersion);
    if (!quiz) return { scorePct: attemptScorePct(attempt) };

    const wrongTopics = new Set(
      attempt.responses.filter((r) => !r.correct)
        .map((r) => quiz.questions.find((q) => q.questionId === r.questionId)?.topic)
        .filter((t): t is string => !!t),
    );
    const peer = (await repos.listPeer(attempt.lectureId))
      .filter((p) => p.status === 'approved' && wrongTopics.has(p.topic))
      .map((p) => ({ explanationId: p.explanationId, topic: p.topic, transcript: p.transcript, durationSec: p.durationSec }));

    return {
      scorePct: attemptScorePct(attempt),
      questions: quiz.questions.map((q) => ({
        ...q,
        response: attempt.responses.find((r) => r.questionId === q.questionId),
      })),
      peerExplanations: peer,
    };
  }

  return router;
}

export function badAttempt(): never {
  throw badRequest('That attempt cannot be modified.');
}
