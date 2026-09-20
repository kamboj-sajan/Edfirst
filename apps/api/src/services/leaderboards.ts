/**
 * Leaderboard snapshots.
 *
 * Rankings are materialised by a scheduled job. A page load reads one record,
 * so adding learners does not make the leaderboard slower to open.
 */
import type { Streak, UserProfile } from '@edfirst/core';
import { buildSnapshot, weekStart } from '@edfirst/core';
import { logger } from '../logger.js';
import { repositories } from '../repos/index.js';

export async function rebuildLeaderboards(courseIds: string[] = []): Promise<number> {
  const repos = repositories();

  const profiles = new Map<string, UserProfile>();
  const streaks = new Map<string, Streak>();
  for (const profile of await repos.allUsers()) {
    profiles.set(profile.userId, profile);
    const streak = await repos.getStreak(profile.userId);
    if (streak) streaks.set(profile.userId, streak);
  }

  const globalEvents = await repos.listPointsForScope(undefined);
  let written = 0;

  for (const period of ['weekly', 'all_time'] as const) {
    await repos.saveLeaderboard(buildSnapshot({
      scope: 'global', period,
      periodStart: period === 'weekly' ? weekStart() : undefined,
      events: globalEvents, profiles, streaks,
    }));
    written += 1;
  }

  for (const courseId of courseIds) {
    const events = await repos.listPointsForScope(courseId);
    for (const period of ['weekly', 'all_time'] as const) {
      await repos.saveLeaderboard(buildSnapshot({
        scope: 'course', courseId, period,
        periodStart: period === 'weekly' ? weekStart() : undefined,
        events, profiles, streaks,
      }));
      written += 1;
    }
  }

  logger.info('leaderboards rebuilt', { snapshots: written, courses: courseIds.length });
  return written;
}
