/**
 * Instructor analytics and insights.
 *
 * Every figure here comes from recorded engagement events and submitted
 * attempts. Per-student rows are visible only to the instructors who own the
 * course, and never to other students.
 */
import { Router } from 'express';
import {
  analyticsConfig, approveClarificationSchema, confusionConfig, hotspots,
} from '@edfirst/core';
import {
  badRequest, body, handler, notFound, param, rateLimit, requireAuth, validate,
} from '../middleware.js';
import { repositories } from '../repos/index.js';
import { requireAnalytics, requireInstructor, requireLectureRead } from '../services/access.js';
import {
  cohortRows, questionRows, recomputeCourse, recomputeHeatmap, recomputeQuestionAnalytics,
} from '../services/analytics.js';
import { approveClarification, recomputeConfusion } from '../services/insights.js';

export function analyticsRoutes(): Router {
  const router = Router();
  const repos = repositories();

  /** Course-level overview. */
  router.get('/course/:courseId', requireAuth, handler(async (req, res) => {
    const { course } = await requireAnalytics(req.principal!, param(req, 'courseId'));
    const lectures = await repos.listLectures(course.courseId);

    const perLecture = await Promise.all(lectures.map(async (lecture) => {
      const [heatmap, questions] = await Promise.all([
        repos.getHeatmap(lecture.lectureId),
        questionRows(lecture.lectureId),
      ]);
      const hardest = questions.rows.filter((r) => r.attempts > 0)[0];
      return {
        lectureId: lecture.lectureId,
        title: lecture.title,
        sourceType: lecture.sourceType,
        status: lecture.status,
        engagement: heatmap
          ? { distinctStudents: heatmap.distinctStudents, eventCount: heatmap.eventCount, computedAt: heatmap.computedAt }
          : undefined,
        hardestQuestion: hardest
          ? { questionId: hardest.questionId, text: hardest.text, failRatePct: hardest.failRatePct, attempts: hardest.attempts }
          : undefined,
        questionsComputedAt: questions.computedAt,
      };
    }));

    res.json({
      course,
      lectures: perLecture,
      recomputeIntervalMinutes: analyticsConfig.recomputeIntervalMinutes,
      note: 'Figures are computed on a schedule from recorded activity. A lecture with no recorded activity shows no figures rather than zeroes.',
    });
  }));

  /** Lecture detail: the heatmap overlay and the question breakdown. */
  router.get('/lecture/:lectureId', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    await requireAnalytics(req.principal!, lecture.courseId);

    const from = req.query.from ? String(req.query.from) : undefined;
    const to = req.query.to ? String(req.query.to) : undefined;

    const heatmap = from || to
      ? await recomputeHeatmap(lecture.lectureId, { windowStart: from, windowEnd: to })
      : await repos.getHeatmap(lecture.lectureId);

    const questions = await questionRows(lecture.lectureId);
    const clusters = await repos.listClusters(lecture.lectureId);

    res.json({
      lecture,
      heatmap,
      hotspots: heatmap ? hotspots(heatmap, 3) : [],
      questions: questions.rows,
      questionsComputedAt: questions.computedAt,
      cohort: await cohortRows(lecture.lectureId, { from, to }),
      insights: clusters,
      minDistinctStudents: confusionConfig.minDistinctStudents,
    });
  }));

  /**
   * The aggregate heatmap, for the student-facing timeline overlay when the
   * viewer is an instructor. Carries no student identifiers.
   */
  router.get('/lecture/:lectureId/heatmap', requireAuth, handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    await requireAnalytics(req.principal!, lecture.courseId);
    const heatmap = await repos.getHeatmap(lecture.lectureId);
    if (!heatmap) throw notFound('No engagement has been recorded for this lecture yet.');
    res.json({ heatmap, hotspots: hotspots(heatmap, 5) });
  }));

  router.post('/lecture/:lectureId/recompute', requireAuth, rateLimit('generation'), handler(async (req, res) => {
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    await requireInstructor(req.principal!, lecture.courseId);

    const [heatmap, aggregates, clusters] = await Promise.all([
      recomputeHeatmap(lecture.lectureId),
      recomputeQuestionAnalytics(lecture.lectureId),
      recomputeConfusion(lecture.lectureId),
    ]);
    res.json({
      heatmap: !!heatmap,
      questionAggregates: aggregates.length,
      insights: clusters.length,
      computedAt: new Date().toISOString(),
    });
  }));

  router.post('/course/:courseId/recompute', requireAuth, rateLimit('generation'), handler(async (req, res) => {
    await requireInstructor(req.principal!, param(req, 'courseId'));
    res.json(await recomputeCourse(param(req, 'courseId')));
  }));

  /* -------------------------------------------------------- insights */

  router.get('/insights/course/:courseId', requireAuth, handler(async (req, res) => {
    const { course } = await requireInstructor(req.principal!, param(req, 'courseId'));
    const lectures = await repos.listLectures(course.courseId);
    const grouped = await Promise.all(lectures.map(async (lecture) => ({
      lecture: { lectureId: lecture.lectureId, title: lecture.title },
      clusters: (await repos.listClusters(lecture.lectureId)).filter((c) => c.status !== 'dismissed'),
    })));
    res.json({
      insights: grouped.filter((g) => g.clusters.length),
      minDistinctStudents: confusionConfig.minDistinctStudents,
      windowDays: confusionConfig.windowDays,
    });
  }));

  router.post('/insights/:lectureId/approve', requireAuth, validate(approveClarificationSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof approveClarificationSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, param(req, 'lectureId'));
    await requireInstructor(req.principal!, lecture.courseId);

    const result = await approveClarification(
      req.principal!, lecture.lectureId, input.clusterId, input.body, input.publish,
    );
    res.json(result);
  }));

  /** Short answers the grader was unsure about, awaiting a human decision. */
  router.get('/reviews/:courseId', requireAuth, handler(async (req, res) => {
    await requireInstructor(req.principal!, param(req, 'courseId'));
    const lectures = await repos.listLectures(param(req, 'courseId'));

    const pending: unknown[] = [];
    for (const lecture of lectures) {
      const quiz = await repos.latestQuiz(lecture.lectureId);
      if (!quiz) continue;
      for (const attempt of await repos.listAttemptsByQuiz(quiz.quizId)) {
        for (const response of attempt.responses.filter((r) => r.needsReview)) {
          const question = quiz.questions.find((q) => q.questionId === response.questionId);
          pending.push({
            attemptId: attempt.attemptId,
            lectureId: lecture.lectureId,
            lectureTitle: lecture.title,
            submittedAt: attempt.submittedAt,
            question: question ? { questionId: question.questionId, text: question.text, rubric: question.rubric } : undefined,
            response,
          });
        }
      }
    }
    if (!lectures.length) throw badRequest('This course has no lectures yet.');
    res.json({ pending });
  }));

  return router;
}
