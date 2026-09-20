'use client';

import { useEffect, useState } from 'react';
import { useApproveClarification, useCourses, useInsights } from '@/lib/hooks';
import { formatTimestamp, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, EmptyState, LoadingPanel, Select,
  Textarea, useToast,
} from '@/components/ui';

export default function InsightsPage() {
  const { data: courses } = useCourses();
  const toast = useToast();
  const [courseId, setCourseId] = useState('');

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const { data, isLoading } = useInsights(courseId);

  if (isLoading) return <LoadingPanel label="Loading insights" />;

  return (
    <>
      <PageHeader
        title="Common confusions"
        description="Recurring tutor questions, grouped. An insight only appears once enough distinct students have asked — volume from one determined student is not a signal about the material."
      />

      <div className="mx-auto max-w-3xl space-y-5 px-5 py-6 sm:px-8">
        <Select value={courseId} onChange={(event) => setCourseId(event.target.value)} aria-label="Course" className="w-auto min-w-44">
          {(courses ?? []).map((course) => <option key={course.courseId} value={course.courseId}>{course.title}</option>)}
        </Select>

        {!data?.insights.length ? (
          <Card>
            <EmptyState
              title="No recurring confusion detected"
              description={`Questions are grouped over the last ${data?.windowDays ?? 14} days, and an insight surfaces at ${data?.minDistinctStudents ?? 3} or more distinct students.`}
            />
          </Card>
        ) : (
          data.insights.map((group) => (
            <section key={group.lecture.lectureId} className="space-y-3">
              <h2 className="text-[15px] font-semibold text-[var(--ink)]">{group.lecture.title}</h2>
              {group.clusters.map((cluster) => (
                <InsightCard
                  key={cluster.clusterId}
                  cluster={cluster}
                  lectureId={group.lecture.lectureId}
                  courseId={courseId}
                  onDone={(message) => toast(message, 'accent')}
                />
              ))}
            </section>
          ))
        )}
      </div>
    </>
  );
}

function InsightCard({
  cluster, lectureId, courseId, onDone,
}: {
  cluster: import('@/lib/types').ConfusionCluster;
  lectureId: string; courseId: string; onDone: (message: string) => void;
}) {
  const approve = useApproveClarification(lectureId, courseId);
  const [body, setBody] = useState(cluster.proposedClarification);
  const [editing, setEditing] = useState(false);

  const approved = cluster.status === 'approved';

  return (
    <Card>
      <CardHeader
        title={cluster.summary}
        description={
          <>
            {cluster.distinctStudents} distinct student{cluster.distinctStudents === 1 ? '' : 's'} ·{' '}
            {cluster.messageCount} question{cluster.messageCount === 1 ? '' : 's'} ·{' '}
            {cluster.locationRef
              ? cluster.locationRef.page !== undefined
                ? `around page ${cluster.locationRef.page}`
                : `around ${formatTimestamp(cluster.locationRef.timeSec ?? 0)}`
              : 'location not determined'}
          </>
        }
        level={3}
        action={approved ? <Badge tone="accent">Published</Badge> : <Badge tone="warn">Needs your decision</Badge>}
      />

      <div className="space-y-4 px-5 pb-5">
        <div>
          <p className="text-[12px] font-medium text-[var(--ink-3)]">What students asked (anonymised)</p>
          <ul className="mt-1.5 space-y-1">
            {cluster.samples.map((sample, index) => (
              <li key={index} className="rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3 py-1.5 text-[12.5px] text-[var(--ink-2)]">
                “{sample}”
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="text-[12px] font-medium text-[var(--ink-3)]">Proposed clarification</p>
          {editing ? (
            <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} className="mt-1.5" aria-label="Clarification text" />
          ) : (
            <p className="mt-1.5 rounded-[var(--radius-control)] border border-[var(--line)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--ink-2)]">
              {body || 'No clarification was proposed. Write one below.'}
            </p>
          )}
          <p className="mt-1.5 text-[11px] text-[var(--ink-3)]">
            Nothing is published to students until you approve it. Once published it is pinned beside the relevant
            part of the material.
          </p>
        </div>

        {!approved ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={approve.isPending}
              onClick={() => approve.mutate(
                { clusterId: cluster.clusterId, body, publish: true },
                { onSuccess: () => onDone('Clarification published to students.') },
              )}
            >
              Approve and publish
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setEditing((value) => !value)}>
              {editing ? 'Done editing' : 'Edit first'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => approve.mutate(
                { clusterId: cluster.clusterId, body, publish: false },
                { onSuccess: () => onDone('Insight dismissed.') },
              )}
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        <p className="text-[11px] text-[var(--ink-3)]">Computed {relativeTime(cluster.computedAt)}</p>
      </div>
    </Card>
  );
}
