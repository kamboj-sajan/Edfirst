'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useCourses, usePendingReviews } from '@/lib/hooks';
import { relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Button, Callout, Card, EmptyState, Input, LoadingPanel, Select, useToast,
} from '@/components/ui';

interface PendingRow {
  attemptId: string; lectureId: string; lectureTitle: string; submittedAt?: string;
  question?: { questionId: string; text: string; rubric?: { mustInclude: string[]; maxScore: number } };
  response?: { text?: string; awarded?: number; maxScore?: number; feedback?: string };
}

export default function GradeReviewPage() {
  const { data: courses } = useCourses();
  const toast = useToast();
  const [courseId, setCourseId] = useState('');
  const [marks, setMarks] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const { data, isLoading, refetch } = usePendingReviews(courseId);
  const pending = (data?.pending ?? []) as unknown as PendingRow[];

  if (isLoading) return <LoadingPanel label="Loading answers to mark" />;

  return (
    <>
      <PageHeader
        title="Answers to mark"
        description="Short answers the automatic marker was not confident about. It routes them here rather than guessing."
      />

      <div className="mx-auto max-w-3xl space-y-4 px-5 py-6 sm:px-8">
        <Select value={courseId} onChange={(event) => setCourseId(event.target.value)} aria-label="Course" className="w-auto min-w-44">
          {(courses ?? []).map((course) => <option key={course.courseId} value={course.courseId}>{course.title}</option>)}
        </Select>

        {!pending.length ? (
          <Card><EmptyState title="Nothing to mark" description="Borderline short answers appear here as they are submitted." /></Card>
        ) : (
          pending.map((row) => {
            const key = `${row.attemptId}-${row.question?.questionId}`;
            const max = row.response?.maxScore ?? row.question?.rubric?.maxScore ?? 1;
            return (
              <Card key={key} className="p-5">
                <p className="text-[12px] text-[var(--ink-3)]">
                  {row.lectureTitle} · submitted {relativeTime(row.submittedAt)}
                </p>
                <p className="mt-1.5 text-[14px] font-medium text-[var(--ink)]">{row.question?.text}</p>

                <div className="mt-3 rounded-[var(--radius-control)] border border-[var(--line)] px-3.5 py-2.5">
                  <p className="text-[11px] font-medium text-[var(--ink-3)]">The answer given</p>
                  <p className="mt-1 text-[13px] text-[var(--ink-2)]">{row.response?.text || 'No answer.'}</p>
                </div>

                {row.question?.rubric ? (
                  <p className="mt-2 text-[12px] text-[var(--ink-3)]">
                    Rubric expects: {row.question.rubric.mustInclude.join(', ')}
                  </p>
                ) : null}

                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-[12px] text-[var(--ink-2)]">
                    Marks out of {max}
                    <Input
                      type="number"
                      min={0}
                      max={max}
                      step={0.5}
                      value={marks[key] ?? row.response?.awarded ?? 0}
                      onChange={(event) => setMarks((current) => ({ ...current, [key]: Number(event.target.value) }))}
                      className="w-20 py-1.5 text-center"
                      aria-label="Marks awarded"
                    />
                  </label>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      await api.post(`/v1/quiz/attempts/${row.attemptId}/review`, {
                        questionId: row.question!.questionId,
                        awarded: marks[key] ?? row.response?.awarded ?? 0,
                      });
                      toast('Marked.', 'accent');
                      void refetch();
                    }}
                  >
                    Save mark
                  </Button>
                </div>
              </Card>
            );
          })
        )}

        <Callout tone="neutral">
          Marking here updates the attempt’s score and the question analytics together, so the fail-rate ranking
          reflects your decision.
        </Callout>
      </div>
    </>
  );
}
