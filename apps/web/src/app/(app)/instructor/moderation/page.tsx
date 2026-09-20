'use client';

import { useEffect, useState } from 'react';
import { useCourses, useModerationQueue, useModeratePeer } from '@/lib/hooks';
import { formatTimestamp, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, EmptyState, LoadingPanel, Select, Textarea, useToast,
} from '@/components/ui';

export default function ModerationPage() {
  const { data: courses } = useCourses();
  const toast = useToast();
  const [courseId, setCourseId] = useState('');

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const { data: queue, isLoading } = useModerationQueue(courseId);
  const moderate = useModeratePeer(courseId);
  const [feedback, setFeedback] = useState<Record<string, string>>({});

  if (isLoading) return <LoadingPanel label="Loading the queue" />;

  return (
    <>
      <PageHeader
        title="Peer explanations"
        description="Nothing here is visible to other learners until you approve it."
      />

      <div className="mx-auto max-w-3xl space-y-4 px-5 py-6 sm:px-8">
        <Select value={courseId} onChange={(event) => setCourseId(event.target.value)} aria-label="Course" className="w-auto min-w-44">
          {(courses ?? []).map((course) => <option key={course.courseId} value={course.courseId}>{course.title}</option>)}
        </Select>

        {!queue?.length ? (
          <Card>
            <EmptyState
              title="Nothing waiting"
              description="Learners are invited to record an explanation after a strong quiz result. Submissions land here first."
            />
          </Card>
        ) : (
          queue.map((explanation) => (
            <Card key={explanation.explanationId} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[14px] font-medium text-[var(--ink)]">{explanation.topic}</p>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                    {explanation.author} · {relativeTime(explanation.createdAt)}
                    {explanation.durationSec ? ` · ${formatTimestamp(explanation.durationSec)}` : ''}
                  </p>
                </div>
                <Badge tone="warn">Pending</Badge>
              </div>

              {explanation.playbackUrl ? (
                <video src={explanation.playbackUrl} controls className="mt-3 aspect-video w-full rounded-[var(--radius-control)] bg-black" />
              ) : (
                <Callout tone="neutral">The recording is not available for playback.</Callout>
              )}

              {explanation.transcript ? (
                <details className="mt-3">
                  <summary className="cursor-pointer text-[12px] font-medium text-[var(--primary)]">Transcript</summary>
                  <p className="mt-1.5 rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                    {explanation.transcript}
                  </p>
                </details>
              ) : null}

              <Textarea
                className="mt-3"
                rows={2}
                placeholder="Feedback for the learner (optional, and sent either way)"
                aria-label="Reviewer feedback"
                value={feedback[explanation.explanationId] ?? ''}
                onChange={(event) => setFeedback((current) => ({ ...current, [explanation.explanationId]: event.target.value }))}
              />

              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  loading={moderate.isPending}
                  onClick={() => moderate.mutate(
                    { explanationId: explanation.explanationId, status: 'approved', feedback: feedback[explanation.explanationId] },
                    { onSuccess: () => toast('Approved and published. Points awarded once.', 'accent') },
                  )}
                >
                  Approve
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => moderate.mutate(
                    { explanationId: explanation.explanationId, status: 'rejected', feedback: feedback[explanation.explanationId] },
                    { onSuccess: () => toast('Not approved. The learner has been told.', 'neutral') },
                  )}
                >
                  Do not publish
                </Button>
              </div>
            </Card>
          ))
        )}
      </div>
    </>
  );
}
