/**
 * Points, streaks, achievements and progress.
 *
 * Every award goes through `award`, which writes a points event under a
 * deterministic key. A repeated action writes the same key, the conditional put
 * fails, and nothing is granted twice — retries, double submits and replayed
 * jobs included.
 */
import type {
  Achievement, Attempt, Lecture, LectureProgress, PointsRuleId, UserProfile,
} from '@edfirst/core';
import {
  applyQualifyingActivity, buildPointsEvent, completionRules, evaluateCompletion,
  localDate, newId, pointsRules, totalPoints, weakTopics, type QualifyingActivity,
} from '@edfirst/core';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';
import { notify } from './notifications.js';

export interface AwardOptions {
  rule: PointsRuleId;
  courseId?: string;
  lectureId?: string;
  quizId?: string;
  submissionId?: string;
  scorePct?: number;
  at?: Date;
}

/** Returns the points actually granted — zero when it was a duplicate. */
export async function award(profile: UserProfile, opts: AwardOptions): Promise<number> {
  const at = opts.at ?? new Date();
  const event = buildPointsEvent({
    userId: profile.userId,
    rule: opts.rule,
    localDate: localDate(at, profile.timezone),
    at: at.toISOString(),
    courseId: opts.courseId,
    lectureId: opts.lectureId,
    quizId: opts.quizId,
    submissionId: opts.submissionId,
    scorePct: opts.scorePct,
  });
  if (!event) return 0;

  const granted = await repositories().awardPoints(event);
  if (granted) {
    logger.info('points awarded', { userId: profile.userId, rule: opts.rule, points: event.points });
  }
  return granted ? event.points : 0;
}

/**
 * Records a day of qualifying learning activity.
 *
 * Signing in is deliberately not one of the qualifying activities — the streak
 * is meant to mean the student studied, not that they opened the page.
 */
export async function recordActivity(
  profile: UserProfile, activity: QualifyingActivity, at: Date = new Date(),
): Promise<{ current: number; longest: number; increased: boolean }> {
  const repos = repositories();
  const previous = await repos.getStreak(profile.userId);
  const next = applyQualifyingActivity(
    previous ?? { userId: profile.userId, current: 0, longest: 0, updatedAt: at.toISOString() },
    at, profile.timezone,
  );
  next.userId = profile.userId;
  const increased = next.current !== (previous?.current ?? 0) || next.lastQualifyingLocalDate !== previous?.lastQualifyingLocalDate;
  if (increased) await repos.saveStreak(next);

  if (next.current >= 7 && (previous?.current ?? 0) < 7) {
    await grant(profile, 'seven_day_streak', 'Seven-day streak', 'You have studied seven days in a row.');
  }
  void activity;
  return { current: next.current, longest: next.longest, increased };
}

export async function grant(
  profile: UserProfile, code: Achievement['code'], title: string, body: string,
): Promise<boolean> {
  const granted = await repositories().grantAchievement({
    userId: profile.userId, code, earnedAt: new Date().toISOString(),
  });
  if (granted) await notify(profile.userId, { kind: 'system', title, body, href: '/profile' });
  return granted;
}

export async function pointsTotal(userId: string): Promise<number> {
  return totalPoints(await repositories().listPointsEvents(userId));
}

/* -------------------------------------------------------------- progress */

export interface ProgressUpdate {
  watchedDeltaSec?: number;
  pagesViewed?: number[];
}

/**
 * Applies a progress report and re-evaluates completion.
 *
 * Coverage is accumulated server-side from reported deltas, and the completion
 * decision is made here from recorded evidence — a client cannot declare a
 * lecture complete.
 */
export async function applyProgress(
  profile: UserProfile, lecture: Lecture, update: ProgressUpdate,
): Promise<{ progress: LectureProgress; completedNow: boolean; pointsAwarded: number }> {
  const repos = repositories();

  const attempts = (await repos.listAttemptsByUser(profile.userId))
    .filter((a) => a.lectureId === lecture.lectureId && a.mode === 'qualifying' && a.submittedAt);

  let completedNow = false;

  const progress = await repos.updateProgress(profile.userId, lecture.lectureId, (current) => {
    const base: LectureProgress = current ?? {
      userId: profile.userId, lectureId: lecture.lectureId, courseId: lecture.courseId,
      watchedSec: 0, pagesViewed: [], quizPassed: false, updatedAt: new Date().toISOString(),
    };
    const pages = new Set([...(base.pagesViewed ?? []), ...(update.pagesViewed ?? [])]);
    const watched = Math.min(
      lecture.durationSec ?? Number.MAX_SAFE_INTEGER,
      base.watchedSec + Math.max(0, update.watchedDeltaSec ?? 0),
    );

    const evaluation = evaluateCompletion({
      lecture,
      progress: { ...base, watchedSec: watched, pagesViewed: [...pages] },
      qualifyingAttempts: attempts,
    });

    completedNow = evaluation.complete && !base.completedAt;

    return {
      ...base,
      watchedSec: watched,
      pagesViewed: [...pages].sort((a, b) => a - b),
      quizPassed: (evaluation.bestScorePct ?? 0) >= completionRules.quizScorePct,
      bestScorePct: evaluation.bestScorePct,
      completedAt: base.completedAt ?? (evaluation.complete ? new Date().toISOString() : undefined),
      completionEvidence: base.completionEvidence ?? evaluation.evidence,
      updatedAt: new Date().toISOString(),
    };
  });

  let pointsAwarded = 0;
  if (completedNow) {
    pointsAwarded = await award(profile, {
      rule: 'lecture_completion', courseId: lecture.courseId, lectureId: lecture.lectureId,
    });
    await recordActivity(profile, 'lecture_completed');
    await grant(profile, 'first_lecture', 'First lecture completed', `You finished “${lecture.title}”.`);
    await notify(profile.userId, {
      kind: 'system',
      title: `“${lecture.title}” complete`,
      body: `${pointsAwarded} points awarded.`,
      href: `/lectures/${lecture.lectureId}`,
    });
  }

  return { progress, completedNow, pointsAwarded };
}

/** Queues the topics a student did poorly on for scheduled review. */
export async function queueWeakTopics(
  userId: string, lectureId: string, attempt: Attempt, breakdown: { topic: string; correct: number; total: number }[],
): Promise<string[]> {
  const weak = weakTopics({
    responses: attempt.responses, score: attempt.score ?? 0, maxScore: attempt.maxScore ?? 0,
    scorePct: 0, topicBreakdown: breakdown, needsReview: false,
  });
  const dueAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
  for (const topic of weak) await repositories().queueReview(userId, lectureId, topic, dueAt);
  return weak;
}

export const pointsCatalogue = () => Object.values(pointsRules);
export const newAchievementId = () => newId('ach');
