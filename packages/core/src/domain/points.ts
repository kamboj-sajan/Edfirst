/**
 * The points ledger.
 *
 * Every award is an event with a deterministic idempotency key. Repeating an
 * action produces the same key, and the repository rejects the duplicate with a
 * conditional write — so retries, double-clicks and replayed jobs cannot farm
 * points.
 */
import { pointsRules } from '../config.js';
import type { PointsEvent, PointsRuleId } from '../types.js';
import { idempotencyKey, newId } from '../util/ids.js';

export interface AwardInput {
  userId: string;
  rule: PointsRuleId;
  localDate: string;
  at: string;
  courseId?: string;
  lectureId?: string;
  quizId?: string;
  submissionId?: string;
  /** For `strong_quiz_performance`, the attempt's percentage. */
  scorePct?: number;
}

/** Bounded bonus: 0 below 70%, rising linearly to the configured maximum. */
export function strongPerformanceBonus(scorePct: number): number {
  const max = pointsRules.strong_quiz_performance.max ?? 15;
  if (scorePct < 70) return 0;
  const ratio = Math.min(1, (scorePct - 70) / 30);
  return Math.round(max * ratio);
}

export function buildPointsEvent(input: AwardInput): PointsEvent | null {
  const rule = pointsRules[input.rule];
  if (!rule) return null;

  let points = rule.points;
  if (input.rule === 'strong_quiz_performance') {
    points = strongPerformanceBonus(input.scorePct ?? 0);
    if (points <= 0) return null;
  }

  // The scope decides what makes two awards "the same action".
  const scopeParts: (string | undefined)[] = (() => {
    switch (rule.scope) {
      case 'per_local_day': return [input.localDate];
      case 'per_lecture': return [input.lectureId];
      case 'per_quiz': return [input.quizId, input.lectureId];
      case 'per_submission': return [input.submissionId];
      default: return [];
    }
  })();

  if (scopeParts.some((p) => p === undefined)) return null;

  return {
    eventId: newId('pts'),
    userId: input.userId,
    rule: input.rule,
    points,
    idempotencyKey: idempotencyKey(input.userId, input.rule, ...scopeParts),
    courseId: input.courseId,
    lectureId: input.lectureId,
    at: input.at,
    localDate: input.localDate,
  };
}

export const totalPoints = (events: PointsEvent[]): number =>
  events.reduce((sum, e) => sum + e.points, 0);
