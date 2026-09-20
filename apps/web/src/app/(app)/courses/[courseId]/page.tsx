'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useCourse } from '@/lib/hooks';
import { formatTimestamp, relativeTime, stageLabel, statusTone } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Card, CardHeader, EmptyState, ErrorNote, LoadingPanel, ProgressBar,
} from '@/components/ui';

export default function CourseDetailPage() {
  const params = useParams<{ courseId: string }>();
  const courseId = params.courseId;
  const { data, isLoading, error, refetch } = useCourse(courseId);
  const [showOutline, setShowOutline] = useState<string | null>(null);

  if (isLoading) return <LoadingPanel label="Loading course" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;
  if (!data) return null;

  const { course, lectures, isInstructor } = data;
  const completed = lectures.filter((l) => l.progress?.completedAt).length;

  return (
    <>
      <PageHeader
        breadcrumb={<Link href="/courses" className="hover:underline">Courses</Link>}
        title={course.title}
        description={course.description}
        actions={
          <>
            {isInstructor ? (
              <Link href={`/instructor/analytics?courseId=${courseId}`}>
                <Button variant="secondary">Course analytics</Button>
              </Link>
            ) : null}
            <Link href="/courses/new"><Button variant="primary">Add material</Button></Link>
          </>
        }
      />

      <div className="mx-auto max-w-5xl space-y-5 px-5 py-6 sm:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">{course.visibility === 'public' ? 'Open to anyone signed in' : course.visibility === 'enrolled' ? 'Enrolled students' : 'Private'}</Badge>
          <Badge tone="neutral">{data.memberCount} member{data.memberCount === 1 ? '' : 's'}</Badge>
          {course.proctoringPolicy !== 'disabled' ? (
            <Badge tone={course.proctoringPolicy === 'required' ? 'warn' : 'neutral'}>
              Proctoring {course.proctoringPolicy} for staked attempts
            </Badge>
          ) : null}
          {course.tags.map((tag) => <Badge key={tag} tone="neutral">{tag}</Badge>)}
        </div>

        {lectures.length ? (
          <Card className="px-5 py-4">
            <ProgressBar
              value={lectures.length ? (completed / lectures.length) * 100 : 0}
              label={`${completed} of ${lectures.length} lectures complete`}
            />
          </Card>
        ) : null}

        <Card>
          <CardHeader
            title="Lectures"
            description={isInstructor ? 'Drag-free ordering follows upload order. Open a lecture to edit its outline or notes.' : undefined}
          />
          {lectures.length === 0 ? (
            <EmptyState
              title="No lectures yet"
              description="Upload a PDF or a recording, or write a lesson directly."
              action={<Link href="/courses/new"><Button variant="primary" size="sm">Add material</Button></Link>}
            />
          ) : (
            <ul className="divide-y divide-[var(--line)]">
              {lectures.map((lecture) => {
                const ready = lecture.status === 'ready' || lecture.status === 'partially_ready';
                const coverage = lecture.sourceType === 'video' && lecture.durationSec && lecture.progress
                  ? (lecture.progress.watchedSec / lecture.durationSec) * 100
                  : lecture.pageCount && lecture.progress
                    ? (new Set(lecture.progress.pagesViewed).size / lecture.pageCount) * 100
                    : 0;

                return (
                  <li key={lecture.lectureId} className="px-5 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] tabular-nums text-[var(--ink-3)]">
                            {String(lecture.order).padStart(2, '0')}
                          </span>
                          {ready ? (
                            <Link
                              href={`/lectures/${lecture.lectureId}`}
                              className="text-[14px] font-medium text-[var(--ink)] hover:text-[var(--primary)]"
                            >
                              {lecture.title}
                            </Link>
                          ) : (
                            <span className="text-[14px] font-medium text-[var(--ink)]">{lecture.title}</span>
                          )}
                          <Badge tone={statusTone(lecture.status)}>{stageLabel(lecture.status)}</Badge>
                          <Badge tone="neutral">{lecture.sourceType}</Badge>
                          {lecture.progress?.completedAt ? <Badge tone="accent">Complete</Badge> : null}
                        </div>

                        {lecture.description ? (
                          <p className="mt-1 text-[12px] text-[var(--ink-3)]">{lecture.description}</p>
                        ) : null}

                        {lecture.statusDetail && lecture.status !== 'ready' ? (
                          <p className="mt-1.5 text-[12px] text-[var(--warn)]">{lecture.statusDetail}</p>
                        ) : null}

                        <p className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-[var(--ink-3)]">
                          {lecture.durationSec ? <span>{formatTimestamp(lecture.durationSec)}</span> : null}
                          {lecture.pageCount ? <span>{lecture.pageCount} pages</span> : null}
                          <span>Added {relativeTime(lecture.createdAt)}</span>
                        </p>

                        {coverage > 0 && !lecture.progress?.completedAt ? (
                          <div className="mt-2 max-w-xs"><ProgressBar value={coverage} showValue={false} /></div>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 gap-2">
                        {ready ? (
                          <Link href={`/lectures/${lecture.lectureId}`}>
                            <Button size="sm" variant="secondary">Study</Button>
                          </Link>
                        ) : (
                          <Link href={`/lectures/${lecture.lectureId}`}>
                            <Button size="sm" variant="ghost">View status</Button>
                          </Link>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
