'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useCourses, useProctoringReviewList, useReviewProctoring } from '@/lib/hooks';
import { formatDateTime, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, EmptyState, LoadingPanel, Modal, Select,
  SimulatedBadge, Spinner, Textarea, useToast,
} from '@/components/ui';

const SIGNAL_LABEL: Record<string, string> = {
  no_face: 'No face visible',
  multiple_faces: 'More than one face visible',
  tab_switch: 'Switched away from the tab',
  camera_lost: 'Camera feed stopped',
  permission_revoked: 'Camera permission ended',
};

interface Media {
  deleted: boolean;
  deletedAt?: string;
  note?: string;
  simulated?: boolean;
  recordings?: string[];
  frames?: string[];
  signals?: { type: string; atMs: number; durationMs?: number; detail?: string; source: string }[];
  consent?: { grantedAt: string; retentionDays: number; policyVersion: string; disclosure: string };
  deleteAfter?: string;
}

export default function ProctoringReviewPage() {
  const { data: courses } = useCourses();
  const toast = useToast();
  const [courseId, setCourseId] = useState('');

  useEffect(() => {
    if (!courseId && courses?.length) setCourseId(courses[0]!.courseId);
  }, [courses, courseId]);

  const { data, isLoading } = useProctoringReviewList(courseId);
  const review = useReviewProctoring(courseId);

  const [openSession, setOpenSession] = useState<string | null>(null);
  const [media, setMedia] = useState<Media | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [note, setNote] = useState('');

  const openReview = async (sessionId: string) => {
    setOpenSession(sessionId);
    setMedia(null);
    setNote('');
    setLoadingMedia(true);
    try {
      setMedia(await api.get<Media>(`/v1/proctoring/review/session/${sessionId}/media`));
    } finally {
      setLoadingMedia(false);
    }
  };

  if (isLoading) return <LoadingPanel label="Loading flagged attempts" />;

  const row = data?.sessions.find((s) => s.session.sessionId === openSession);

  return (
    <>
      <PageHeader
        title="Integrity review"
        description="Attempts with a detected signal, for a human to look at. Reviewing never changes a score — scoring comes from the answers alone."
      />

      <div className="mx-auto max-w-3xl space-y-4 px-5 py-6 sm:px-8">
        <Select value={courseId} onChange={(event) => setCourseId(event.target.value)} aria-label="Course" className="w-auto min-w-44">
          {(courses ?? []).map((course) => <option key={course.courseId} value={course.courseId}>{course.title}</option>)}
        </Select>

        <Callout tone="neutral" title="What a flag means, and what it does not">
          A flag records that an automated check noticed something — a face not visible, repeated tab switching, a
          camera cutting out. It is a prompt to look, not a finding. Recordings are deleted automatically
          {data?.retentionDays ? ` after ${data.retentionDays} days` : ''} and are visible only to this course’s
          instructors and to administrators.
        </Callout>

        {!data?.sessions.length ? (
          <Card><EmptyState title="Nothing flagged" description="Attempts appear here only when a signal was detected during a proctored attempt." /></Card>
        ) : (
          data.sessions.map(({ session, student, lecture, attempt, mediaAvailable }) => (
            <Card key={session.sessionId} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-[var(--ink)]">{student.displayName}</p>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                    {lecture?.title ?? 'Lecture'} · attempt {relativeTime(attempt?.submittedAt ?? session.startedAt)}
                    {attempt?.scorePct !== undefined ? ` · scored ${attempt.scorePct}%` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {session.simulated ? <SimulatedBadge what="Seeded sample" title="Demo mode records nothing. These signals come from the seeded sample data." /> : null}
                  {session.reviewedAt
                    ? <Badge tone={session.reviewOutcome === 'concern' ? 'danger' : 'accent'}>Reviewed: {session.reviewOutcome?.replace('_', ' ')}</Badge>
                    : <Badge tone="warn">Awaiting review</Badge>}
                </div>
              </div>

              <ul className="mt-3 space-y-1">
                {session.signals.map((signal, index) => (
                  <li key={index} className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3 py-1.5 text-[12px]">
                    <span className="text-[var(--ink-2)]">{SIGNAL_LABEL[signal.type] ?? signal.type}</span>
                    <span className="tabular-nums text-[var(--ink-3)]">
                      at {Math.floor(signal.atMs / 60000)}m{String(Math.floor((signal.atMs % 60000) / 1000)).padStart(2, '0')}s
                      {signal.durationMs ? ` · ${Math.round(signal.durationMs / 1000)}s` : ''}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => openReview(session.sessionId)}>
                  {mediaAvailable ? 'Open review' : 'Open details'}
                </Button>
                {!session.reviewedAt && attempt ? (
                  <span className="text-[11px] text-[var(--ink-3)]">
                    A commitment relying on this attempt cannot settle until you decide.
                  </span>
                ) : null}
              </div>
            </Card>
          ))
        )}
      </div>

      <Modal
        open={!!openSession}
        onClose={() => setOpenSession(null)}
        title="Review this attempt"
        description={row ? `${row.student.displayName} · ${row.lecture?.title ?? ''}` : undefined}
        wide
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpenSession(null)}>Close</Button>
            {(['no_concern', 'inconclusive', 'concern'] as const).map((outcome) => (
              <Button
                key={outcome}
                variant={outcome === 'concern' ? 'danger' : outcome === 'no_concern' ? 'primary' : 'secondary'}
                loading={review.isPending}
                onClick={() => {
                  if (!openSession) return;
                  review.mutate({ sessionId: openSession, outcome, note }, {
                    onSuccess: () => {
                      toast('Recorded. The score is unchanged.', 'accent');
                      setOpenSession(null);
                    },
                  });
                }}
              >
                {outcome === 'no_concern' ? 'No concern' : outcome === 'inconclusive' ? 'Inconclusive' : 'Concern'}
              </Button>
            ))}
          </>
        }
      >
        {loadingMedia ? <Spinner label="Loading the recording" /> : media ? (
          <div className="space-y-4">
            {media.deleted ? (
              <Callout tone="neutral" title="Recording deleted">
                {media.note} {media.deletedAt ? `Deleted ${formatDateTime(media.deletedAt)}.` : ''}
                You can still record a decision from the signals below.
              </Callout>
            ) : media.simulated ? (
              <Callout tone="simulated" title="No recording exists">
                This session was created in demo mode, where EdFirst never opens a camera. The signals below are
                seeded sample data so the review flow can be exercised honestly.
              </Callout>
            ) : (
              <>
                {media.recordings?.length ? (
                  <div className="space-y-2">
                    {media.recordings.map((url, index) => (
                      <video key={index} src={url} controls className="w-full rounded-[var(--radius-control)] bg-black" />
                    ))}
                  </div>
                ) : null}
                {media.frames?.length ? (
                  <div className="grid grid-cols-4 gap-2">
                    {media.frames.map((url, index) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={index} src={url} alt={`Captured frame ${index + 1}`} className="rounded-md border border-[var(--line)]" />
                    ))}
                  </div>
                ) : null}
              </>
            )}

            <div>
              <p className="text-[12px] font-medium text-[var(--ink-3)]">Detected signals</p>
              <ul className="mt-1.5 space-y-1">
                {(media.signals ?? []).map((signal, index) => (
                  <li key={index} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-[var(--ink-2)]">{SIGNAL_LABEL[signal.type] ?? signal.type}</span>
                    <span className="text-[var(--ink-3)]">
                      {Math.round(signal.atMs / 1000)}s · reported by {signal.source}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {media.consent ? (
              <details>
                <summary className="cursor-pointer text-[12px] font-medium text-[var(--primary)]">
                  What this student agreed to
                </summary>
                <p className="mt-1.5 rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
                  {media.consent.disclosure}
                </p>
                <p className="mt-1 text-[11px] text-[var(--ink-3)]">
                  Consented {formatDateTime(media.consent.grantedAt)} · policy {media.consent.policyVersion} ·
                  deleted after {media.consent.retentionDays} days
                  {media.deleteAfter ? ` (${formatDateTime(media.deleteAfter)})` : ''}
                </p>
              </details>
            ) : null}

            <Textarea
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="A note for the record (optional)"
              aria-label="Review note"
            />

            <Callout tone="neutral">
              Whichever you choose, the student’s score does not change. A finding of concern only means this attempt
              stops counting toward a staked commitment.
            </Callout>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
