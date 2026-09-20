'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import {
  useCourseAnalytics, useCourses, useLectureAnalytics, useRecomputeAnalytics,
} from '@/lib/hooks';
import { formatDateTime, formatTimestamp, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, EmptyState, Input, LoadingPanel, Select,
  useToast,
} from '@/components/ui';
import { EngagementHeatmap, RankedBars, StatTile } from '@/components/charts';

function Analytics() {
  const search = useSearchParams();
  const toast = useToast();
  const { data: courses } = useCourses();

  const [courseId, setCourseId] = useState(search.get('courseId') ?? '');
  const [lectureId, setLectureId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const { data: course, isLoading } = useCourseAnalytics(courseId);
  const { data: lecture } = useLectureAnalytics(
    lectureId,
    from ? new Date(from).toISOString() : undefined,
    to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
  );
  const recompute = useRecomputeAnalytics(lectureId);

  useEffect(() => {
    if (!lectureId && course?.lectures.length) setLectureId(course.lectures[0]!.lectureId);
  }, [course, lectureId]);

  if (isLoading) return <LoadingPanel label="Loading analytics" />;

  return (
    <>
      <PageHeader
        title="Course analytics"
        description="Where students actually struggle, from recorded playback and submitted attempts. A lecture with no recorded activity shows no figures rather than zeroes."
      />

      <div className="mx-auto max-w-5xl space-y-5 px-5 py-6 sm:px-8">
        <div className="flex flex-wrap gap-2">
          <Select value={courseId} onChange={(event) => { setCourseId(event.target.value); setLectureId(''); }} aria-label="Course" className="w-auto min-w-44">
            {(courses ?? []).map((c) => <option key={c.courseId} value={c.courseId}>{c.title}</option>)}
          </Select>
          {course?.lectures.length ? (
            <Select value={lectureId} onChange={(event) => setLectureId(event.target.value)} aria-label="Lecture" className="w-auto min-w-44">
              {course.lectures.map((l) => <option key={l.lectureId} value={l.lectureId}>{l.title}</option>)}
            </Select>
          ) : null}
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--ink-3)]">
            From
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto min-w-36 py-1.5 text-[12px]" aria-label="From date" />
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-[var(--ink-3)]">
            To
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-auto min-w-36 py-1.5 text-[12px]" aria-label="To date" />
          </label>
          {lectureId ? (
            <Button
              size="sm"
              variant="secondary"
              loading={recompute.isPending}
              onClick={() => recompute.mutate(undefined, { onSuccess: () => toast('Recomputed.', 'accent') })}
            >
              Recompute now
            </Button>
          ) : null}
        </div>

        {!course?.lectures.length ? (
          <Card><EmptyState title="No lectures in this course yet" description="Analytics appear once there is material and recorded activity." /></Card>
        ) : null}

        {/* -------------------------------------------- course overview */}
        {course?.lectures.length ? (
          <Card>
            <CardHeader
              title="Across the course"
              description={`Recomputed about every ${course.recomputeIntervalMinutes} minutes.`}
            />
            <ul className="divide-y divide-[var(--line)]">
              {course.lectures.map((row) => (
                <li key={row.lectureId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setLectureId(row.lectureId)}
                      className="text-left text-[13px] font-medium text-[var(--ink)] hover:text-[var(--primary)]"
                    >
                      {row.title}
                    </button>
                    <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">
                      {row.engagement
                        ? `${row.engagement.distinctStudents} student${row.engagement.distinctStudents === 1 ? '' : 's'} · ${row.engagement.eventCount} playback events`
                        : 'No playback recorded'}
                    </p>
                  </div>
                  {row.hardestQuestion ? (
                    <div className="min-w-0 max-w-sm text-right">
                      <p className="truncate text-[12px] text-[var(--ink-2)]" title={row.hardestQuestion.text}>
                        {row.hardestQuestion.text}
                      </p>
                      <Badge tone={row.hardestQuestion.failRatePct > 50 ? 'danger' : 'warn'}>
                        {row.hardestQuestion.failRatePct}% fail · n={row.hardestQuestion.attempts}
                      </Badge>
                    </div>
                  ) : (
                    <span className="text-[11px] text-[var(--ink-3)]">No attempts yet</span>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        {/* ------------------------------------------- lecture detail */}
        {lecture ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatTile
                label="Students with playback"
                value={lecture.heatmap?.distinctStudents ?? 0}
                sublabel={lecture.heatmap ? `${lecture.heatmap.eventCount} events recorded` : 'Nothing recorded'}
              />
              <StatTile
                label="Questions attempted"
                value={lecture.questions.filter((q) => q.attempts > 0).length}
                sublabel={`of ${lecture.questions.length} in the quiz`}
              />
              <StatTile
                label="Recurring confusions"
                value={lecture.insights.length}
                tone={lecture.insights.length ? 'warn' : 'ink'}
                sublabel={`Surfaced at ${lecture.minDistinctStudents}+ distinct students`}
              />
            </div>

            {lecture.lecture.sourceType === 'video' ? (
              <Card className="p-5">
                <EngagementHeatmap
                  cells={lecture.heatmap?.buckets ?? []}
                  durationSec={lecture.heatmap?.durationSec ?? lecture.lecture.durationSec ?? 0}
                  computedAt={lecture.heatmap?.computedAt}
                  subtitle="Concentration of pauses and rewinds along the lecture timeline."
                />
                {lecture.hotspots.length ? (
                  <div className="mt-4 border-t border-[var(--line)] pt-3">
                    <p className="text-[12px] font-medium text-[var(--ink)]">Most revisited moments</p>
                    <ul className="mt-1.5 space-y-1">
                      {lecture.hotspots.map((spot) => (
                        <li key={spot.startSec} className="flex items-center justify-between gap-3 text-[12px]">
                          <span className="tabular-nums text-[var(--ink-2)]">
                            {formatTimestamp(spot.startSec)} – {formatTimestamp(spot.endSec)}
                          </span>
                          <span className="text-[var(--ink-3)]">
                            {spot.rewinds} rewinds · {spot.pauses} pauses · {spot.distinctStudents} students
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </Card>
            ) : null}

            <Card className="p-5">
              <RankedBars
                title="Questions ranked by fail rate"
                subtitle="Worst first, so the least understood concept is the first thing you see."
                tone="series-3"
                data={lecture.questions
                  .filter((question) => question.attempts > 0)
                  .map((question) => ({
                    label: question.text,
                    value: question.failRatePct,
                    caption: (
                      <>
                        {question.attempts} attempt{question.attempts === 1 ? '' : 's'} ·{' '}
                        {Math.round(question.avgTimeMs / 1000)}s average
                        {question.topIncorrectOption
                          ? ` · most picked wrong answer: “${question.topIncorrectOption.text}” (${question.topIncorrectOption.count})`
                          : ''}
                        {' · '}
                        <Link
                          href={`/lectures/${lecture.lecture.lectureId}`}
                          className="text-[var(--primary)] hover:underline"
                        >
                          {question.sourceRef.page !== undefined
                            ? `page ${question.sourceRef.page}`
                            : formatTimestamp(question.sourceRef.timeSec ?? 0)}
                        </Link>
                      </>
                    ),
                  }))}
                note={
                  lecture.questionsComputedAt
                    ? `Computed from submitted attempts, last updated ${formatDateTime(lecture.questionsComputedAt)}.`
                    : 'No attempts have been submitted for this quiz yet.'
                }
              />
            </Card>

            {lecture.cohort.length ? (
              <Card>
                <CardHeader
                  title="Per-student playback"
                  description="Visible only to this course’s instructors, and never aggregated across courses you do not own."
                />
                <div className="overflow-x-auto px-5 pb-5">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr className="text-left text-[var(--ink-3)]">
                        <th className="border-b border-[var(--line)] py-2 font-medium">Student</th>
                        <th className="border-b border-[var(--line)] py-2 text-right font-medium">Plays</th>
                        <th className="border-b border-[var(--line)] py-2 text-right font-medium">Pauses</th>
                        <th className="border-b border-[var(--line)] py-2 text-right font-medium">Rewinds</th>
                        <th className="border-b border-[var(--line)] py-2 text-right font-medium">Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lecture.cohort.map((row) => (
                        <tr key={row.userId}>
                          <td className="border-b border-[var(--line)] py-2 font-mono text-[11px] text-[var(--ink-2)]">
                            {row.userId.slice(0, 14)}…
                          </td>
                          <td className="border-b border-[var(--line)] py-2 text-right tabular-nums text-[var(--ink-2)]">{row.plays}</td>
                          <td className="border-b border-[var(--line)] py-2 text-right tabular-nums text-[var(--ink-2)]">{row.pauses}</td>
                          <td className="border-b border-[var(--line)] py-2 text-right tabular-nums text-[var(--ink-2)]">{row.rewinds}</td>
                          <td className="border-b border-[var(--line)] py-2 text-right text-[var(--ink-3)]">{relativeTime(row.lastSeen)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ) : null}

            <Callout tone="neutral" title="How to read this together">
              The heatmap shows confusion from behaviour — where students go back. The fail-rate ranking shows it from
              outcomes. The insights screen shows it from what students ask. Where all three point at the same part of
              a lecture, that is where the material needs work.
            </Callout>
          </>
        ) : null}
      </div>
    </>
  );
}

export default function AnalyticsPage() {
  return <Suspense fallback={<LoadingPanel />}><Analytics /></Suspense>;
}
