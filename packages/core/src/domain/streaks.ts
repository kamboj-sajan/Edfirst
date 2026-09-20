/**
 * Streaks.
 *
 * Rules, stated once so the UI and the tests agree:
 *  - A day counts only if the student did *qualifying learning activity*:
 *    finishing a lecture, submitting a quiz, submitting a peer explanation, or
 *    asking the tutor about course material. Signing in is not enough.
 *  - Days are calendar days in the profile timezone.
 *  - The streak increments on the first qualifying activity of a new local day.
 *  - Repeat activity on the same local day changes nothing.
 *  - A streak resets only once a day has been *missed* — that is, when the gap
 *    to the last qualifying day is two days or more. Being idle so far today
 *    does not reset anything.
 */
import type { Streak } from '../types.js';
import { daysBetween, localDate } from '../util/time.js';

export const QUALIFYING_ACTIVITIES = [
  'lecture_completed', 'quiz_submitted', 'peer_explanation_submitted', 'tutor_question',
] as const;
export type QualifyingActivity = (typeof QUALIFYING_ACTIVITIES)[number];

export function applyQualifyingActivity(
  streak: Streak | undefined,
  at: Date | string,
  timezone: string,
): Streak {
  const today = localDate(at, timezone);
  const base: Streak = streak ?? {
    userId: '', current: 0, longest: 0, updatedAt: new Date().toISOString(),
  };

  if (!base.lastQualifyingLocalDate) {
    return { ...base, current: 1, longest: Math.max(1, base.longest), lastQualifyingLocalDate: today, updatedAt: new Date(at).toISOString() };
  }

  const gap = daysBetween(base.lastQualifyingLocalDate, today);
  if (gap <= 0) return base;                       // same local day (or clock skew)

  const current = gap === 1 ? base.current + 1 : 1; // 1 = consecutive, >1 = missed day
  return {
    ...base,
    current,
    longest: Math.max(base.longest, current),
    lastQualifyingLocalDate: today,
    updatedAt: new Date(at).toISOString(),
  };
}

/** The streak as it should be *displayed* now — decayed if a day was missed,
 *  but never decayed merely because today is not finished yet. */
export function effectiveStreak(streak: Streak | undefined, now: Date, timezone: string): number {
  if (!streak?.lastQualifyingLocalDate) return 0;
  const gap = daysBetween(streak.lastQualifyingLocalDate, localDate(now, timezone));
  if (gap <= 1) return streak.current;
  return 0;
}

/** True when the student has a live streak but has not yet qualified today. */
export function needsReminderToday(streak: Streak | undefined, now: Date, timezone: string): boolean {
  if (!streak?.lastQualifyingLocalDate) return false;
  return daysBetween(streak.lastQualifyingLocalDate, localDate(now, timezone)) === 1 && streak.current > 0;
}
