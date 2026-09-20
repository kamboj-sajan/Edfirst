'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  useExtraction, useLecture, useLectureAnalytics, useProcessingStatus,
  useRetryStage, useSaveOutline,
} from '@/lib/hooks';
import { formatTimestamp, stageLabel, statusTone } from '@/lib/format';
import type { SourceRef } from '@/lib/types';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Card, ErrorNote, LoadingPanel, Tab, TabList, TabPanel, Tabs, useToast,
} from '@/components/ui';
import { PdfViewer, TextLectureViewer, VideoPlayer, type SourceHandle } from '@/components/viewers';
import {
  DiscussionPanel, NotesPanel, OutlinePanel, ProcessingPanel, QuizPanel, TutorPanel,
} from '@/components/workspace';
import { useSource } from '@/lib/hooks';

function Workspace() {
  const params = useParams<{ lectureId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const lectureId = params.lectureId;

  const { data, isLoading, error, refetch } = useLecture(lectureId);
  const processing = data?.lecture.status !== 'ready' && data?.lecture.status !== 'partially_ready'
    && data?.lecture.status !== 'failed';
  const { data: status } = useProcessingStatus(lectureId, !!processing);
  const retry = useRetryStage(lectureId);
  const saveOutline = useSaveOutline(lectureId);

  const ready = data?.lecture.status === 'ready' || data?.lecture.status === 'partially_ready';
  const { data: source } = useSource(lectureId, !!ready);
  const { data: extraction } = useExtraction(lectureId, !!ready);
  const { data: analytics } = useLectureAnalytics(
    data?.isInstructor && data.lecture.sourceType === 'video' ? lectureId : '',
  );

  const viewerRef = useRef<SourceHandle>(null);
  const [tab, setTab] = useState(search.get('tab') ?? 'notes');
  const [highlightPage, setHighlightPage] = useState<number | undefined>();

  const navigate = useCallback<(ref: SourceRef) => void>((ref) => {
    if (ref.lectureId && ref.lectureId !== lectureId) {
      router.push(`/lectures/${ref.lectureId}`);
      return;
    }
    if (ref.type === 'page' && ref.page !== undefined) {
      viewerRef.current?.goToPage(ref.page);
      setHighlightPage(ref.page);
      setTimeout(() => setHighlightPage(undefined), 1600);
    } else if (ref.timeSec !== undefined) {
      viewerRef.current?.goToTime(ref.timeSec);
    }
    // On a narrow screen the source is behind a tab; bring it forward.
    if (window.matchMedia('(max-width: 1023px)').matches) setTab('source');
  }, [lectureId, router]);

  const reportProgress = useCallback((payload: { watchedDeltaSec?: number; pagesViewed?: number[] }) => {
    void api.post('/v1/progress', { lectureId, ...payload }).catch(() => { /* progress is best effort */ });
  }, [lectureId]);

  if (isLoading) return <LoadingPanel label="Opening lecture" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;
  if (!data) return null;

  const { lecture, course, notes, outline, quiz, clarifications, isInstructor } = data;
  const job = status?.job ?? data.job;

  const viewer = !ready || !source ? (
    <Card className="p-5">
      <ProcessingPanel
        job={job}
        canRetry={isInstructor || lecture.createdBy === data.course.ownerId}
        retrying={retry.isPending}
        onRetry={(stage) => retry.mutate(stage, { onSuccess: () => toast('Retrying that stage.', 'neutral') })}
      />
    </Card>
  ) : lecture.sourceType === 'pdf' ? (
    <PdfViewer
      ref={viewerRef}
      url={source.url}
      pageCount={source.pageCount}
      highlightPage={highlightPage}
      onPageView={(page) => reportProgress({ pagesViewed: [page] })}
    />
  ) : lecture.sourceType === 'video' ? (
    <VideoPlayer
      ref={viewerRef}
      url={source.url}
      lectureId={lectureId}
      durationHint={source.durationSec}
      showHeatmap={isInstructor}
      heatmap={analytics?.heatmap
        ? { cells: analytics.heatmap.buckets, durationSec: analytics.heatmap.durationSec, computedAt: analytics.heatmap.computedAt }
        : null}
      onWatched={(delta) => reportProgress({ watchedDeltaSec: delta })}
    />
  ) : (
    <TextLectureViewer url={source.url} />
  );

  const panels = (
    <Tabs value={tab} onChange={setTab} className="flex h-full flex-col">
      <TabList label="Study tools">
        {/* The source has its own pane on a wide screen, and a tab on a narrow one. */}
        <span className="contents lg:hidden"><Tab value="source">Source</Tab></span>
        <Tab value="outline">Outline</Tab>
        <Tab value="notes">Notes</Tab>
        <Tab value="quiz">Quiz</Tab>
        <Tab value="tutor">Tutor</Tab>
        <Tab value="discussion">Discussion</Tab>
      </TabList>

      <div className="scroll-panel flex-1 px-1 py-4">
        <TabPanel value="source" className="lg:hidden">{viewer}</TabPanel>
        <TabPanel value="outline">
          <OutlinePanel
            outline={outline}
            onNavigate={navigate}
            editable={isInstructor}
            onSave={(sections) => saveOutline.mutate(sections, { onSuccess: () => toast('Outline saved as a new version.', 'accent') })}
          />
        </TabPanel>
        <TabPanel value="notes">
          <NotesPanel
            notes={notes}
            lectureId={lectureId}
            onNavigate={navigate}
            clarifications={clarifications}
            editable={isInstructor}
          />
        </TabPanel>
        <TabPanel value="quiz">
          <QuizPanel lectureId={lectureId} quizId={quiz?.quizId} questionCount={quiz?.questionCount} />
        </TabPanel>
        <TabPanel value="tutor">
          <TutorPanel courseId={course.courseId} lectureId={lectureId} onNavigate={navigate} />
        </TabPanel>
        <TabPanel value="discussion">
          <DiscussionPanel lectureId={lectureId} clarifications={clarifications} />
        </TabPanel>
      </div>
    </Tabs>
  );

  return (
    <>
      <PageHeader
        breadcrumb={
          <>
            <Link href="/courses" className="hover:underline">Courses</Link>
            {' / '}
            <Link href={`/courses/${course.courseId}`} className="hover:underline">{course.title}</Link>
          </>
        }
        title={lecture.title}
        description={lecture.description}
        actions={
          <>
            <Badge tone={statusTone(lecture.status)}>{stageLabel(lecture.status)}</Badge>
            {lecture.durationSec ? <Badge tone="neutral">{formatTimestamp(lecture.durationSec)}</Badge> : null}
            {lecture.pageCount ? <Badge tone="neutral">{lecture.pageCount} pages</Badge> : null}
            {extraction?.origin.mode === 'demo' ? <Badge tone="simulated">Demo processing</Badge> : null}
          </>
        }
      />

      {/* Desktop: source beside the tools. Mobile: everything in tabs. */}
      <div className="grid gap-4 px-4 py-4 sm:px-6 lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section aria-label="Source material" className="hidden min-h-0 lg:block">
          <Card className="h-full overflow-hidden p-3">{viewer}</Card>
        </section>
        <section aria-label="Study tools" className="min-h-0">
          <Card className="h-full overflow-hidden px-4 lg:px-5">{panels}</Card>
        </section>
      </div>
    </>
  );
}

export default function LectureWorkspacePage() {
  return (
    <Suspense fallback={<LoadingPanel />}>
      <Workspace />
    </Suspense>
  );
}
