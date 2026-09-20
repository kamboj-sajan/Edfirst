/**
 * Progress reporting, video engagement ingestion and the student dashboard.
 */
import { Router } from 'express';
import {
  analyticsConfig, effectiveStreak, engagementBatchSchema, newId, progressSchema,
  totalPoints, type EngagementEvent,
} from '@edfirst/core';
import { body, handler, notFound, requireAuth, validate } from '../middleware.js';
import { repositories } from '../repos/index.js';
import { requireLectureRead } from '../services/access.js';
import { applyProgress } from '../services/gamification.js';
import { listVisibleCourses } from '../services/access.js';

export function progressRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.post('/', requireAuth, validate(progressSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof progressSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, input.lectureId);
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');

    const result = await applyProgress(profile, lecture, {
      watchedDeltaSec: input.watchedDeltaSec,
      pagesViewed: input.pagesViewed,
    });
    res.json(result);
  }));

  /**
   * Batched video engagement events.
   *
   * The client buffers and posts in batches rather than per event. These rows
   * are raw per-student data: they are readable only by the owning instructor,
   * and are excluded from tutor context and from general logs.
   */
  router.post('/engagement', requireAuth, validate(engagementBatchSchema), handler(async (req, res) => {
    const input = body<import('zod').infer<typeof engagementBatchSchema>>(req);
    const { lecture } = await requireLectureRead(req.principal!, input.lectureId);

    const events: EngagementEvent[] = input.events.map((e) => ({
      eventId: newId('evt'),
      lectureId: lecture.lectureId,
      courseId: lecture.courseId,
      userId: req.principal!.userId,
      type: e.type,
      positionSec: e.positionSec,
      fromSec: e.fromSec,
      rate: e.rate,
      at: e.at,
    }));
    await repos.saveEngagementEvents(events);
    res.status(202).json({ accepted: events.length, batchSize: analyticsConfig.eventBatchSize });
  }));

  /** Everything the dashboard needs, in one request. */
  router.get('/dashboard', requireAuth, handler(async (req, res) => {
    const userId = req.principal!.userId;
    const profile = await repos.getUser(userId);
    if (!profile) throw notFound('Your profile could not be loaded.');

    const [progress, attempts, goals, streak, points, achievements, notifications, reviewQueue, courses] =
      await Promise.all([
        repos.listProgress(userId),
        repos.listAttemptsByUser(userId, 50),
        repos.listGoals(userId),
        repos.getStreak(userId),
        repos.listPointsEvents(userId),
        repos.listAchievements(userId),
        repos.listNotifications(userId, 10),
        repos.listReviewQueue(userId),
        listVisibleCourses(req.principal!),
      ]);

    const inProgress = progress
      .filter((p) => !p.completedAt)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .slice(0, 6);

    const continueCards = await Promise.all(inProgress.map(async (p) => {
      const lecture = await repos.getLecture(p.lectureId);
      const course = lecture ? await repos.getCourse(lecture.courseId) : undefined;
      return lecture && course ? { lecture, course, progress: p } : undefined;
    }));

    const submitted = attempts.filter((a) => a.submittedAt && a.maxScore);
    const averageScorePct = submitted.length
      ? Math.round((submitted.reduce((s, a) => s + ((a.score ?? 0) / (a.maxScore || 1)) * 100, 0) / submitted.length) * 10) / 10
      : undefined;

    // Activity by local day, so the chart matches the streak rules.
    const activity = new Map<string, number>();
    for (const event of points) activity.set(event.localDate, (activity.get(event.localDate) ?? 0) + event.points);

    res.json({
      profile,
      points: totalPoints(points),
      streak: {
        current: effectiveStreak(streak, new Date(), profile.timezone),
        longest: streak?.longest ?? 0,
        lastQualifyingLocalDate: streak?.lastQualifyingLocalDate,
      },
      achievements,
      continueLearning: continueCards.filter(Boolean),
      recentCourses: courses.slice(0, 6),
      quizPerformance: {
        attempts: submitted.length,
        averageScorePct,
        recent: submitted.slice(0, 5).map((a) => ({
          attemptId: a.attemptId, lectureId: a.lectureId, submittedAt: a.submittedAt,
          scorePct: a.maxScore ? Math.round(((a.score ?? 0) / a.maxScore) * 1000) / 10 : 0,
        })),
      },
      activityByDay: [...activity.entries()].sort().map(([date, value]) => ({ date, points: value })),
      goals: goals.filter((g) => g.chainStatus !== 'settled' && g.chainStatus !== 'cancelled'),
      upcomingDeadlines: goals
        .filter((g) => g.chainStatus === 'active' || g.chainStatus === 'submitted')
        .map((g) => ({ goalId: g.goalId, deadline: g.terms.deadline, courseId: g.courseId }))
        .sort((a, b) => (a.deadline < b.deadline ? -1 : 1))
        .slice(0, 5),
      notifications,
      reviewQueue,
      isNewUser: progress.length === 0 && courses.length === 0,
    });
  }));

  return router;
}
