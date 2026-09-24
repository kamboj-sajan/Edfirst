/**
 * Scheduled work.
 *
 * These run on timers inside the server process, so there is no external
 * scheduler to configure and a deployment behaves the same way as a local run.
 * A container that is scaled to more than one instance would run them more
 * than once; each is written to be idempotent for that reason.
 */
import { analyticsConfig, effectiveStreak, leaderboardConfig, needsReminderToday, nextLocalMidnight } from '@edfirst/core';
import { logger } from './logger.js';
import { repositories } from './repos/index.js';
import { recomputeCourse } from './services/analytics.js';
import { recomputeConfusion } from './services/insights.js';
import { rebuildLeaderboards } from './services/leaderboards.js';
import { deleteExpiredRecordings } from './services/proctoring.js';
import { PostgresDocumentStore } from './repos/postgresStore.js';
import { notify } from './services/notifications.js';

/**
 * Reminds learners with a live streak who have not yet studied today.
 *
 * "Today" is the learner's own local day, and the reminder is only sent when
 * their local evening has arrived — a 9pm nudge should land at 9pm where they
 * are, not where the server is.
 */
export async function sendStreakReminders(now = new Date()): Promise<{ sent: number }> {
  const repos = repositories();
  let sent = 0;

  for (const profile of await repos.allUsers()) {
    const streak = await repos.getStreak(profile.userId);
    if (!streak || effectiveStreak(streak, now, profile.timezone) === 0) continue;
    if (!needsReminderToday(streak, now, profile.timezone)) continue;

    // Only within the last four hours of their local day.
    const midnight = nextLocalMidnight(now, profile.timezone).getTime();
    const hoursLeft = (midnight - now.getTime()) / 3_600_000;
    if (hoursLeft > 4 || hoursLeft < 0) continue;

    const recent = await repos.listNotifications(profile.userId, 10);
    const alreadyToday = recent.some((n) =>
      n.kind === 'streak_reminder' && (now.getTime() - new Date(n.createdAt).getTime()) < 20 * 3_600_000);
    if (alreadyToday) continue;

    await notify(profile.userId, {
      kind: 'streak_reminder',
      title: `Keep your ${streak.current}-day streak`,
      body: 'Finish a lecture, take a quiz, or ask the tutor about your material before your day ends.',
      href: '/dashboard',
      alsoPush: true,
    });
    sent += 1;
  }

  logger.info('streak reminders sent', { sent });
  return { sent };
}

/** Warns about commitments whose deadline is close. */
export async function sendGoalDeadlineReminders(now = new Date()): Promise<{ sent: number }> {
  const repos = repositories();
  const soon = new Date(now.getTime() + 48 * 3_600_000).toISOString();
  const goals = await repos.listGoalsByDeadline(now.toISOString(), soon);

  let sent = 0;
  for (const goal of goals) {
    if (goal.chainStatus !== 'active' && goal.chainStatus !== 'submitted') continue;
    const recent = await repos.listNotifications(goal.userId, 20);
    if (recent.some((n) => n.kind === 'goal_deadline' && n.href?.includes(goal.goalId)
      && (now.getTime() - new Date(n.createdAt).getTime()) < 24 * 3_600_000)) continue;

    await notify(goal.userId, {
      kind: 'goal_deadline',
      title: 'A learning commitment is due soon',
      body: `Deadline: ${new Date(goal.terms.deadline).toUTCString()}.`,
      href: `/goals/${goal.goalId}`,
      alsoPush: true,
    });
    sent += 1;
  }
  return { sent };
}

export async function recomputeAnalytics(): Promise<{ courses: number; lectures: number }> {
  const repos = repositories();
  const seen = new Set<string>();
  const courses = [...await repos.listPublicCourses(500)];
  for (const profile of await repos.allUsers()) {
    for (const course of await repos.listCoursesByOwner(profile.userId)) courses.push(course);
  }

  let lectures = 0;
  for (const course of courses) {
    if (seen.has(course.courseId)) continue;
    seen.add(course.courseId);
    const result = await recomputeCourse(course.courseId);
    lectures += result.lectures;
    for (const lecture of await repos.listLectures(course.courseId)) {
      await recomputeConfusion(lecture.lectureId);
    }
  }
  await rebuildLeaderboards([...seen]);
  return { courses: seen.size, lectures };
}

const timers: NodeJS.Timeout[] = [];

const every = (minutes: number, name: string, fn: () => Promise<unknown>): void => {
  const run = () => {
    fn().catch((error) => logger.error('scheduled job failed', { job: name, reason: (error as Error).message }));
  };
  const timer = setInterval(run, minutes * 60_000);
  timer.unref();
  timers.push(timer);
};

/**
 * Deletes rows whose TTL has passed.
 *
 * Neither store expires rows on its own, so without this the short-lived
 * records — wallet nonces, upload quotas — accumulate forever. Reads already
 * ignore expired rows, so this is housekeeping rather than correctness.
 */
export async function sweepExpiredRows(): Promise<{ removed: number }> {
  const store = repositories().store;
  if (!(store instanceof PostgresDocumentStore)) return { removed: 0 };
  const removed = await store.sweepExpired();
  if (removed > 0) logger.info('expired rows swept', { removed });
  return { removed };
}

/** Starts the in-process schedules used by a local run. */
export function startScheduledJobs(): void {
  every(analyticsConfig.recomputeIntervalMinutes, 'analytics', recomputeAnalytics);
  every(leaderboardConfig.recomputeIntervalMinutes, 'leaderboards', () => rebuildLeaderboards([]));
  every(60, 'retention', deleteExpiredRecordings);
  every(60, 'expired-rows', sweepExpiredRows);
  every(30, 'streak-reminders', sendStreakReminders);
  every(60, 'goal-deadlines', sendGoalDeadlineReminders);
  logger.info('scheduled jobs started', { jobs: timers.length });
}

export function stopScheduledJobs(): void {
  for (const timer of timers) clearInterval(timer);
  timers.length = 0;
}

// `npm run jobs -w @edfirst/api` runs every job once and exits.
if (process.argv[1]?.endsWith('jobs.js') && process.env.EDFIRST_RUN_JOBS_ONCE !== '0') {
  void (async () => {
    logger.info('running scheduled jobs once');
    logger.info('analytics', await recomputeAnalytics());
    logger.info('retention', await deleteExpiredRecordings());
    logger.info('expired-rows', await sweepExpiredRows());
    logger.info('reminders', await sendStreakReminders());
    logger.info('deadlines', await sendGoalDeadlineReminders());
    process.exit(0);
  })();
}
