/**
 * Instructor analytics.
 *
 * Both views are computed from recorded data on a schedule, not on page load:
 * the heatmap from batched client engagement events, the question breakdown
 * from submitted attempts. Neither ever contains a placeholder value — an
 * absence of data is reported as an absence.
 */
import type {
  EngagementEvent, LectureHeatmap, QuestionAggregate,
} from '@edfirst/core';
import {
  aggregateQuestions, analyticsConfig, buildHeatmap, rankByFailRate,
  type QuestionAnalyticsRow,
} from '@edfirst/core';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';

export async function recomputeHeatmap(
  lectureId: string, opts: { windowStart?: string; windowEnd?: string } = {},
): Promise<LectureHeatmap | undefined> {
  const repos = repositories();
  const lecture = await repos.getLecture(lectureId);
  if (!lecture || lecture.sourceType !== 'video') return undefined;

  const events = await repos.listEngagementEvents(lectureId);
  const heatmap = buildHeatmap({
    lectureId,
    courseId: lecture.courseId,
    durationSec: lecture.durationSec ?? 0,
    events,
    bucketSec: analyticsConfig.heatmapBucketSec,
    windowStart: opts.windowStart,
    windowEnd: opts.windowEnd,
  });
  await repos.saveHeatmap(heatmap);
  return heatmap;
}

export async function recomputeQuestionAnalytics(lectureId: string): Promise<QuestionAggregate[]> {
  const repos = repositories();
  const quiz = await repos.latestQuiz(lectureId);
  if (!quiz) return [];

  const lecture = await repos.getLecture(lectureId);
  const attempts = await repos.listAttemptsByQuiz(quiz.quizId);
  const aggregates = aggregateQuestions(quiz, attempts)
    .map((a) => ({ ...a, courseId: lecture?.courseId ?? '' }));

  await repos.saveQuestionAggregates(aggregates);
  return aggregates;
}

export async function questionRows(lectureId: string): Promise<{
  rows: QuestionAnalyticsRow[]; computedAt?: string; quizId?: string;
}> {
  const repos = repositories();
  const quiz = await repos.latestQuiz(lectureId);
  if (!quiz) return { rows: [] };
  const aggregates = await repos.listQuestionAggregates(quiz.quizId);
  return {
    rows: rankByFailRate(quiz, aggregates),
    computedAt: aggregates[0]?.computedAt,
    quizId: quiz.quizId,
  };
}

/** Recomputes every lecture in a course. Driven by the scheduled job. */
export async function recomputeCourse(courseId: string): Promise<{ lectures: number }> {
  const repos = repositories();
  const lectures = await repos.listLectures(courseId);
  for (const lecture of lectures) {
    await recomputeHeatmap(lecture.lectureId);
    await recomputeQuestionAnalytics(lecture.lectureId);
  }
  logger.info('course analytics recomputed', { courseId, lectures: lectures.length });
  return { lectures: lectures.length };
}

/**
 * Per-student rows for the owning instructor. Raw engagement events stay out of
 * general logs and are never exposed outside this course.
 */
export async function cohortRows(lectureId: string, opts: { from?: string; to?: string } = {}): Promise<{
  userId: string; plays: number; pauses: number; rewinds: number; lastSeen: string;
}[]> {
  const events = await repositories().listEngagementEvents(lectureId);
  const inWindow = (e: EngagementEvent) =>
    (!opts.from || e.at >= opts.from) && (!opts.to || e.at <= opts.to);

  const byUser = new Map<string, { plays: number; pauses: number; rewinds: number; lastSeen: string }>();
  for (const e of events.filter(inWindow)) {
    const row = byUser.get(e.userId) ?? { plays: 0, pauses: 0, rewinds: 0, lastSeen: e.at };
    if (e.type === 'play') row.plays += 1;
    if (e.type === 'pause') row.pauses += 1;
    if (e.type === 'seek_backward') row.rewinds += 1;
    if (e.at > row.lastSeen) row.lastSeen = e.at;
    byUser.set(e.userId, row);
  }
  return [...byUser.entries()].map(([userId, row]) => ({ userId, ...row }));
}
