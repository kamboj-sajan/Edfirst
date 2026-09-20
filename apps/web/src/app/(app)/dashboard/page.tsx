'use client';

import Link from 'next/link';
import { useCheckIn, useDashboard } from '@/lib/hooks';
import { formatDate, formatTimestamp, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, EmptyState, ErrorNote, LoadingPanel,
  ProgressBar, useToast,
} from '@/components/ui';
import { BarChart, LineChart, ScoreMeter, StatTile, StreakStrip } from '@/components/charts';

export default function DashboardPage() {
  const { data, isLoading, error, refetch } = useDashboard();
  const checkIn = useCheckIn();
  const toast = useToast();

  if (isLoading) return <LoadingPanel label="Loading your dashboard" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;
  if (!data) return null;

  const { profile, streak, quizPerformance } = data;
  const firstName = profile.displayName.split(' ')[0];

  return (
    <>
      <PageHeader
        title={`Welcome back, ${firstName}`}
        description="Pick up where you left off, or bring in something new to study."
        actions={
          <>
            <Button
              variant="secondary"
              loading={checkIn.isPending}
              onClick={() =>
                checkIn.mutate(undefined, {
                  onSuccess: (result) =>
                    toast(
                      result.alreadyCheckedIn
                        ? 'Already checked in today.'
                        : `Checked in — ${result.points} points.`,
                      result.alreadyCheckedIn ? 'neutral' : 'accent',
                    ),
                })
              }
            >
              Daily check-in
            </Button>
            <Button variant="primary" onClick={() => { window.location.href = '/courses/new'; }}>
              Upload material
            </Button>
          </>
        }
      />

      <div className="mx-auto max-w-6xl space-y-6 px-5 py-6 sm:px-8">
        {data.isNewUser ? (
          <Card className="animate-rise overflow-hidden">
            <EmptyState
              title="Nothing here yet — that is the right place to start"
              description="Create a course and upload a lecture. EdFirst will pull out the text, tables and figures, build an outline, then write notes and a quiz that point back at the source."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link href="/courses/new">
                    <Button variant="primary">Create your first course</Button>
                  </Link>
                  <Link href="/courses">
                    <Button variant="secondary">Browse available courses</Button>
                  </Link>
                </div>
              }
              icon={
                <svg width="40" height="40" viewBox="0 0 48 48" fill="none" aria-hidden="true">
                  <rect x="8" y="10" width="32" height="28" rx="4" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M16 20h16M16 27h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              }
            />
          </Card>
        ) : null}

        {/* --------------------------------------------------- stat row */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Points" value={data.points} tone="primary" sublabel="Gamification points, not tokens" />
          <StatTile
            label="Current streak"
            value={streak.current}
            unit={streak.current === 1 ? 'day' : 'days'}
            tone="accent"
            sublabel={<StreakStrip current={streak.current} longest={streak.longest} />}
          />
          <StatTile
            label="Quiz average"
            value={quizPerformance.averageScorePct ?? '—'}
            unit={quizPerformance.averageScorePct !== undefined ? '%' : undefined}
            sublabel={`${quizPerformance.attempts} submitted attempt${quizPerformance.attempts === 1 ? '' : 's'}`}
          />
          <StatTile
            label="Active commitments"
            value={data.goals.length}
            tone={data.upcomingDeadlines.length ? 'warn' : 'ink'}
            sublabel={
              data.upcomingDeadlines[0]
                ? `Next deadline ${relativeTime(data.upcomingDeadlines[0].deadline)}`
                : 'None running'
            }
          />
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          {/* ------------------------------------------ continue learning */}
          <div className="space-y-6 lg:col-span-2">
            <Card>
              <CardHeader
                title="Continue learning"
                description="Lectures you have started but not finished."
                action={<Link href="/courses" className="text-[12px] text-[var(--primary)] hover:underline">All courses</Link>}
              />
              {data.continueLearning.length ? (
                <ul className="divide-y divide-[var(--line)]">
                  {data.continueLearning.map(({ lecture, course, progress }) => {
                    const coverage = lecture.sourceType === 'video' && lecture.durationSec
                      ? (progress.watchedSec / lecture.durationSec) * 100
                      : lecture.pageCount
                        ? (new Set(progress.pagesViewed).size / lecture.pageCount) * 100
                        : 0;
                    return (
                      <li key={lecture.lectureId}>
                        <Link
                          href={`/lectures/${lecture.lectureId}`}
                          className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-[var(--surface-2)]"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[14px] font-medium text-[var(--ink)]">{lecture.title}</p>
                            <p className="mt-0.5 truncate text-[12px] text-[var(--ink-3)]">{course.title}</p>
                            <div className="mt-2 max-w-xs">
                              <ProgressBar value={coverage} showValue={false} />
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <Badge tone="neutral">{lecture.sourceType}</Badge>
                            {lecture.sourceType === 'video' && lecture.durationSec ? (
                              <p className="mt-1.5 text-[11px] tabular-nums text-[var(--ink-3)]">
                                {formatTimestamp(progress.watchedSec)} / {formatTimestamp(lecture.durationSec)}
                              </p>
                            ) : null}
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <EmptyState
                  title="Nothing in progress"
                  description="Open a lecture from one of your courses to get going."
                  action={<Link href="/courses"><Button variant="secondary" size="sm">Browse courses</Button></Link>}
                />
              )}
            </Card>

            <div className="grid gap-4 sm:grid-cols-2">
              <Card className="p-5">
                <BarChart
                  title="Learning activity"
                  subtitle="Points earned per day"
                  data={data.activityByDay.slice(-14).map((day) => ({
                    label: new Date(day.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
                    value: day.points,
                  }))}
                  valueSuffix=" pts"
                />
              </Card>
              <Card className="p-5">
                <LineChart
                  title="Quiz performance"
                  subtitle="Score on each submitted attempt"
                  valueSuffix="%"
                  yMax={100}
                  data={[...quizPerformance.recent].reverse().map((attempt, index) => ({
                    label: attempt.submittedAt ? formatDate(attempt.submittedAt) : `#${index + 1}`,
                    value: attempt.scorePct,
                  }))}
                />
              </Card>
            </div>
          </div>

          {/* -------------------------------------------------- side rail */}
          <div className="space-y-6">
            {data.goals.length ? (
              <Card>
                <CardHeader title="Active commitments" level={3} />
                <ul className="divide-y divide-[var(--line)]">
                  {data.goals.slice(0, 3).map((goal) => (
                    <li key={goal.goalId}>
                      <Link href={`/goals/${goal.goalId}`} className="block px-5 py-3.5 hover:bg-[var(--surface-2)]">
                        <p className="text-[13px] font-medium text-[var(--ink)]">
                          {goal.terms.type === 'min_quiz_score'
                            ? `Score at least ${goal.terms.minScorePct}%`
                            : `Finish ${goal.terms.lectureIds.length} lecture${goal.terms.lectureIds.length === 1 ? '' : 's'}`}
                        </p>
                        <p className="mt-1 text-[11px] text-[var(--ink-3)]">
                          Due {relativeTime(goal.terms.deadline)}
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
                <div className="px-5 pb-4">
                  <Link href="/goals" className="text-[12px] text-[var(--primary)] hover:underline">
                    All commitments
                  </Link>
                </div>
              </Card>
            ) : (
              <Card className="p-5">
                <h3 className="text-[15px] font-semibold text-[var(--ink)]">Learning commitments</h3>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-3)]">
                  Stake a small amount on finishing something by a date. Entirely optional — everything else works
                  without a wallet.
                </p>
                <Link href="/goals/new" className="mt-3 inline-block">
                  <Button variant="secondary" size="sm">Set a commitment</Button>
                </Link>
              </Card>
            )}

            {data.reviewQueue.length ? (
              <Card>
                <CardHeader
                  title="Worth another look"
                  description="Topics you scored low on recently."
                  level={3}
                />
                <ul className="space-y-1 px-5 pb-4">
                  {data.reviewQueue.slice(0, 5).map((item) => (
                    <li key={`${item.lectureId}-${item.topic}`}>
                      <Link
                        href={`/lectures/${item.lectureId}`}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] hover:bg-[var(--surface-2)]"
                      >
                        <span className="min-w-0 truncate text-[var(--ink-2)]">{item.topic}</span>
                        <span className="shrink-0 text-[11px] text-[var(--ink-3)]">{relativeTime(item.dueAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            {quizPerformance.recent[0] ? (
              <Card className="p-5">
                <ScoreMeter
                  value={quizPerformance.recent[0].scorePct}
                  label="Most recent quiz"
                  sublabel={
                    <Link href={`/attempts/${quizPerformance.recent[0].attemptId}`} className="text-[var(--primary)] hover:underline">
                      Review the answers
                    </Link>
                  }
                />
              </Card>
            ) : null}

            {data.notifications.length ? (
              <Card>
                <CardHeader title="Recent" level={3} />
                <ul className="divide-y divide-[var(--line)]">
                  {data.notifications.slice(0, 4).map((notification) => (
                    <li key={notification.notificationId} className="px-5 py-3">
                      <p className="text-[12px] font-medium text-[var(--ink)]">{notification.title}</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--ink-3)]">{notification.body}</p>
                    </li>
                  ))}
                </ul>
                <div className="px-5 pb-4">
                  <Link href="/notifications" className="text-[12px] text-[var(--primary)] hover:underline">
                    All notifications
                  </Link>
                </div>
              </Card>
            ) : null}

            {streak.current > 0 ? (
              <Callout tone="accent" title={`${streak.current}-day streak`}>
                A day counts when you finish a lecture, submit a quiz, submit an explanation, or ask the tutor about
                your material. Signing in alone does not count.
              </Callout>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}
