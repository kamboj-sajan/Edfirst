'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useCourses } from '@/lib/hooks';
import { PageHeader } from '@/components/shell';
import { Card, EmptyState, LoadingPanel, Select } from '@/components/ui';
import { TutorPanel } from '@/components/workspace';

export default function TutorPage() {
  const router = useRouter();
  const { data: courses, isLoading } = useCourses();
  const [courseId, setCourseId] = useState('');

  if (isLoading) return <LoadingPanel />;

  const effective = courseId || courses?.[0]?.courseId || '';

  return (
    <>
      <PageHeader
        title="Tutor"
        description="Answers come only from material you have access to, and always carry a reference you can follow."
      />

      <div className="mx-auto max-w-3xl space-y-4 px-5 py-6 sm:px-8">
        {!courses?.length ? (
          <Card><EmptyState title="No material to ask about yet" description="Upload a lecture first, then the tutor has something to work from." /></Card>
        ) : (
          <>
            <Select value={effective} onChange={(event) => setCourseId(event.target.value)} aria-label="Course">
              {courses.map((course) => (
                <option key={course.courseId} value={course.courseId}>{course.title}</option>
              ))}
            </Select>
            <Card className="p-5">
              <TutorPanel
                key={effective}
                courseId={effective}
                onNavigate={(ref) => router.push(`/lectures/${ref.lectureId}`)}
              />
            </Card>
          </>
        )}
      </div>
    </>
  );
}
