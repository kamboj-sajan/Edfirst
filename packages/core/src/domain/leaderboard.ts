/**
 * Leaderboards are precomputed into snapshots by a scheduled job. A page load
 * reads one record; it never ranks every user on demand.
 *
 * Tie-break, stated explicitly and shown in the UI: equal points are ordered by
 * who reached that total first (earliest qualifying points event), then by
 * display name, so the ordering is stable between recomputations.
 */
import { leaderboardConfig } from '../config.js';
import type { LeaderboardEntry, LeaderboardSnapshot, PointsEvent, Streak, UserProfile } from '../types.js';
import { newId } from '../util/ids.js';

export interface LeaderboardInput {
  scope: 'global' | 'course';
  courseId?: string;
  period: 'weekly' | 'all_time';
  periodStart?: string;
  events: PointsEvent[];
  profiles: Map<string, UserProfile>;
  streaks: Map<string, Streak>;
}

export function buildSnapshot(input: LeaderboardInput): LeaderboardSnapshot {
  const filtered = input.events.filter((e) => {
    if (input.scope === 'course' && e.courseId !== input.courseId) return false;
    if (input.period === 'weekly' && input.periodStart && e.at < input.periodStart) return false;
    return true;
  });

  const totals = new Map<string, { points: number; earliest: string }>();
  for (const e of filtered) {
    const acc = totals.get(e.userId) ?? { points: 0, earliest: e.at };
    acc.points += e.points;
    if (e.at < acc.earliest) acc.earliest = e.at;
    totals.set(e.userId, acc);
  }

  const rows = [...totals.entries()].map(([userId, acc]) => {
    const profile = input.profiles.get(userId);
    return {
      userId,
      displayName: profile?.displayName ?? 'Learner',
      points: acc.points,
      streak: input.streaks.get(userId)?.current ?? 0,
      tieBreak: { earliestPointsAt: acc.earliest },
      visible: profile?.leaderboardVisible !== false,
    };
  });

  rows.sort((a, b) =>
    b.points - a.points ||
    (a.tieBreak.earliestPointsAt < b.tieBreak.earliestPointsAt ? -1 : a.tieBreak.earliestPointsAt > b.tieBreak.earliestPointsAt ? 1 : 0) ||
    a.displayName.localeCompare(b.displayName));

  const entries: LeaderboardEntry[] = rows
    .slice(0, leaderboardConfig.size)
    .map((r, i) => ({ ...r, rank: i + 1 }));

  return {
    snapshotId: newId('lb'),
    scope: input.scope,
    courseId: input.courseId,
    period: input.period,
    periodStart: input.periodStart,
    entries,
    computedAt: new Date().toISOString(),
  };
}

/**
 * A student who opted out of the leaderboard is hidden from everyone else but
 * still sees their own row and rank.
 */
export function viewFor(snapshot: LeaderboardSnapshot, viewerId: string): LeaderboardSnapshot {
  return {
    ...snapshot,
    entries: snapshot.entries.map((e) =>
      e.visible || e.userId === viewerId
        ? e
        : { ...e, displayName: 'Hidden learner', userId: 'hidden' }),
  };
}

export function rankOf(snapshot: LeaderboardSnapshot, userId: string): LeaderboardEntry | undefined {
  return snapshot.entries.find((e) => e.userId === userId);
}
