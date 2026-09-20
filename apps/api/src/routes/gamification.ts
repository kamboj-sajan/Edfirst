/**
 * Leaderboards, points history, streaks and achievements.
 */
import { Router } from 'express';
import {
  effectiveStreak, leaderboardConfig, rankOf, totalPoints, viewFor,
} from '@edfirst/core';
import { handler, notFound, param, requireAuth } from '../middleware.js';
import { repositories } from '../repos/index.js';
import { requireCourseRead } from '../services/access.js';
import { pointsCatalogue } from '../services/gamification.js';
import { rebuildLeaderboards } from '../services/leaderboards.js';

export function gamificationRoutes(): Router {
  const router = Router();
  const repos = repositories();

  router.get('/leaderboard', requireAuth, handler(async (req, res) => {
    const scope = req.query.scope === 'course' ? 'course' : 'global';
    const period = req.query.period === 'weekly' ? 'weekly' : 'all_time';
    const courseId = req.query.courseId ? String(req.query.courseId) : undefined;
    if (scope === 'course') {
      if (!courseId) throw notFound('Choose a course.');
      await requireCourseRead(req.principal!, courseId);
    }

    let snapshot = await repos.getLeaderboard(scope, courseId, period);
    // Ranking is precomputed; a missing snapshot is built once, not per load.
    if (!snapshot) {
      await rebuildLeaderboards(courseId ? [courseId] : []);
      snapshot = await repos.getLeaderboard(scope, courseId, period);
    }
    if (!snapshot) return res.json({ snapshot: undefined, you: undefined });

    const visible = viewFor(snapshot, req.principal!.userId);
    res.json({
      snapshot: visible,
      you: rankOf(snapshot, req.principal!.userId),
      computedAt: snapshot.computedAt,
      recomputeIntervalMinutes: leaderboardConfig.recomputeIntervalMinutes,
      tieBreakRule: 'Equal points are ordered by who reached that total first, then alphabetically.',
    });
  }));

  router.get('/points', requireAuth, handler(async (req, res) => {
    const events = await repos.listPointsEvents(req.principal!.userId);
    res.json({
      total: totalPoints(events),
      events: events.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 100),
      rules: pointsCatalogue(),
    });
  }));

  router.get('/streak', requireAuth, handler(async (req, res) => {
    const profile = await repos.getUser(req.principal!.userId);
    if (!profile) throw notFound('Your profile could not be loaded.');
    const streak = await repos.getStreak(profile.userId);
    res.json({
      current: effectiveStreak(streak, new Date(), profile.timezone),
      longest: streak?.longest ?? 0,
      lastQualifyingLocalDate: streak?.lastQualifyingLocalDate,
      timezone: profile.timezone,
      rule: 'A day counts when you complete a lecture, submit a quiz, submit an explanation, or ask the tutor about your material. Signing in alone does not count.',
    });
  }));

  router.get('/achievements', requireAuth, handler(async (req, res) => {
    res.json({ achievements: await repos.listAchievements(param(req, 'userId') || req.principal!.userId) });
  }));

  return router;
}
