'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useCourses, useEnroll, useMe } from '@/lib/hooks';
import { formatDate, relativeTime, statusTone } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Card, EmptyState, ErrorNote, Input, LoadingPanel, ProgressBar,
  Select, useToast,
} from '@/components/ui';

type Sort = 'recent' | 'title' | 'progress';

export default function CoursesPage() {
  const { data: courses, isLoading, error, refetch } = useCourses();
  const { data: me } = useMe();
  const enroll = useEnroll();
  const toast = useToast();

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [filter, setFilter] = useState<'all' | 'mine' | 'in_progress' | 'complete'>('all');

  const visible = useMemo(() => {
    if (!courses) return [];
    const needle = query.trim().toLowerCase();
    return courses
      .filter((course) => {
        if (needle && !`${course.title} ${course.description} ${course.tags.join(' ')}`.toLowerCase().includes(needle)) {
          return false;
        }
        if (filter === 'mine') return course.ownerId === me?.profile.userId;
        if (filter === 'in_progress') return course.completionPct > 0 && course.completionPct < 100;
        if (filter === 'complete') return course.completionPct === 100 && course.lectureCount > 0;
        return true;
      })
      .sort((a, b) => {
        if (sort === 'title') return a.title.localeCompare(b.title);
        if (sort === 'progress') return b.completionPct - a.completionPct;
        return (b.lastActivityAt ?? b.updatedAt).localeCompare(a.lastActivityAt ?? a.updatedAt);
      });
  }, [courses, query, sort, filter, me?.profile.userId]);

  if (isLoading) return <LoadingPanel label="Loading your courses" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;

  return (
    <>
      <PageHeader
        title="Courses"
        description="Everything you own, teach or are enrolled in."
        actions={<Link href="/courses/new"><Button variant="primary">New course</Button></Link>}
      />

      <div className="mx-auto max-w-6xl space-y-5 px-5 py-6 sm:px-8">
        {/* Filters sit in one row above the content. */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-48 flex-1">
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search courses"
              aria-label="Search courses"
            />
          </div>
          <Select
            value={filter}
            onChange={(event) => setFilter(event.target.value as typeof filter)}
            aria-label="Filter courses"
            className="w-auto min-w-44"
          >
            <option value="all">All courses</option>
            <option value="mine">Mine</option>
            <option value="in_progress">In progress</option>
            <option value="complete">Completed</option>
          </Select>
          <Select
            value={sort}
            onChange={(event) => setSort(event.target.value as Sort)}
            aria-label="Sort courses"
            className="w-auto min-w-44"
          >
            <option value="recent">Recent activity</option>
            <option value="title">Title</option>
            <option value="progress">Progress</option>
          </Select>
        </div>

        {visible.length === 0 ? (
          <Card>
            <EmptyState
              title={query ? 'No course matches that' : 'No courses yet'}
              description={
                query
                  ? 'Try a different search, or clear the filters.'
                  : 'Create a course to upload your own material, or join one that has been shared with you.'
              }
              action={<Link href="/courses/new"><Button variant="primary" size="sm">Create a course</Button></Link>}
            />
          </Card>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {visible.map((course) => (
              <Card as="li" key={course.courseId} className="flex flex-col p-5 transition-shadow hover:shadow-[var(--shadow-raised)]">
                <div className="flex items-start justify-between gap-3">
                  <Link href={`/courses/${course.courseId}`} className="min-w-0">
                    <h2 className="text-[15px] font-semibold text-[var(--ink)] hover:text-[var(--primary)]">
                      {course.title}
                    </h2>
                  </Link>
                  <div className="flex shrink-0 gap-1.5">
                    {course.personal ? <Badge tone="neutral">Personal</Badge> : null}
                    {course.ownerId === me?.profile.userId ? <Badge tone="primary">Owner</Badge> : null}
                  </div>
                </div>

                <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-[var(--ink-3)]">
                  {course.description || 'No description yet.'}
                </p>

                <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[var(--ink-3)]">
                  <div className="flex gap-1">
                    <dt>Lectures</dt>
                    <dd className="font-medium tabular-nums text-[var(--ink-2)]">{course.lectureCount}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt>Ready</dt>
                    <dd className="font-medium tabular-nums text-[var(--ink-2)]">{course.readyCount}</dd>
                  </div>
                  {course.lastActivityAt ? (
                    <div className="flex gap-1">
                      <dt>Last studied</dt>
                      <dd className="font-medium text-[var(--ink-2)]">{relativeTime(course.lastActivityAt)}</dd>
                    </div>
                  ) : null}
                </dl>

                {course.lectureCount > 0 ? (
                  <div className="mt-3">
                    <ProgressBar
                      value={course.completionPct}
                      label={`${course.completedCount} of ${course.lectureCount} complete`}
                    />
                  </div>
                ) : null}

                <div className="mt-4 flex items-center gap-2 pt-1">
                  <Link href={`/courses/${course.courseId}`} className="flex-1">
                    <Button variant="secondary" size="sm" className="w-full">Open</Button>
                  </Link>
                  {course.visibility === 'public' && course.ownerId !== me?.profile.userId ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={enroll.isPending}
                      onClick={() => enroll.mutate(course.courseId, { onSuccess: () => toast('Enrolled.', 'accent') })}
                    >
                      Join
                    </Button>
                  ) : null}
                </div>
              </Card>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
