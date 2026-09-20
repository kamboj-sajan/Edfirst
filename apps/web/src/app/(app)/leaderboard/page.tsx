'use client';

import { useState } from 'react';
import { useCourses, useLeaderboard, useMe, useUpdateProfile } from '@/lib/hooks';
import { formatDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Callout, Card, Checkbox, EmptyState, LoadingPanel, Select, cx, useToast,
} from '@/components/ui';

export default function LeaderboardPage() {
  const { data: me } = useMe();
  const { data: courses } = useCourses();
  const updateProfile = useUpdateProfile();
  const toast = useToast();

  const [scope, setScope] = useState<'global' | 'course'>('global');
  const [period, setPeriod] = useState<'weekly' | 'all_time'>('all_time');
  const [courseId, setCourseId] = useState('');

  const effectiveCourse = courseId || courses?.[0]?.courseId || '';
  const { data, isLoading } = useLeaderboard(scope, period, scope === 'course' ? effectiveCourse : undefined);

  return (
    <>
      <PageHeader
        title="Leaderboard"
        description="Points from studying, not tokens. Rankings are precomputed on a schedule rather than recalculated for every visit."
      />

      <div className="mx-auto max-w-3xl space-y-4 px-5 py-6 sm:px-8">
        <div className="flex flex-wrap gap-2">
          <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="Scope" className="w-auto min-w-44">
            <option value="global">Everyone</option>
            <option value="course">One course</option>
          </Select>
          {scope === 'course' ? (
            <Select value={effectiveCourse} onChange={(e) => setCourseId(e.target.value)} aria-label="Course" className="w-auto min-w-44">
              {(courses ?? []).map((course) => (
                <option key={course.courseId} value={course.courseId}>{course.title}</option>
              ))}
            </Select>
          ) : null}
          <Select value={period} onChange={(e) => setPeriod(e.target.value as typeof period)} aria-label="Period" className="w-auto min-w-44">
            <option value="all_time">All time</option>
            <option value="weekly">This week</option>
          </Select>
        </div>

        {isLoading ? <LoadingPanel /> : !data?.snapshot?.entries.length ? (
          <Card><EmptyState title="Nothing ranked yet" description="Points appear here once learners start studying." /></Card>
        ) : (
          <Card>
            <ol className="divide-y divide-[var(--line)]">
              {data.snapshot.entries.map((entry) => {
                const isYou = entry.userId === me?.profile.userId;
                return (
                  <li
                    key={`${entry.rank}-${entry.userId}`}
                    className={cx('flex items-center gap-3 px-5 py-3', isYou && 'bg-[var(--primary-soft)]')}
                  >
                    <span className={cx(
                      'w-7 shrink-0 text-center text-[13px] font-semibold tabular-nums',
                      entry.rank <= 3 ? 'text-[var(--primary)]' : 'text-[var(--ink-3)]',
                    )}>
                      {entry.rank}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--ink)]">
                      {entry.displayName}
                      {isYou ? <Badge tone="primary">You</Badge> : null}
                    </span>
                    {entry.streak > 0 ? (
                      <span className="shrink-0 text-[11px] text-[var(--ink-3)]">{entry.streak}-day streak</span>
                    ) : null}
                    <span className="w-16 shrink-0 text-right text-[13px] font-semibold tabular-nums text-[var(--ink)]">
                      {entry.points}
                    </span>
                  </li>
                );
              })}
            </ol>
          </Card>
        )}

        {data?.you && !data.snapshot?.entries.some((e) => e.userId === me?.profile.userId) ? (
          <Callout tone="primary" title={`You are ranked ${data.you.rank}`}>
            {data.you.points} points.
          </Callout>
        ) : null}

        <Card className="space-y-3 p-5">
          <p className="text-[12px] text-[var(--ink-3)]">
            {data?.tieBreakRule}
            {data?.computedAt ? ` Last computed ${formatDateTime(data.computedAt)}; it refreshes about every ${data.recomputeIntervalMinutes} minutes.` : ''}
          </p>
          {me ? (
            <Checkbox
              checked={me.profile.leaderboardVisible !== false}
              onChange={(event) => updateProfile.mutate(
                { leaderboardVisible: event.target.checked },
                { onSuccess: () => toast('Leaderboard preference saved.', 'accent') },
              )}
              label="Show my name on leaderboards"
              description="With this off, other learners see a hidden entry in your place. You still see your own rank."
            />
          ) : null}
        </Card>
      </div>
    </>
  );
}
