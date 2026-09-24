'use client';

/**
 * Near-live view of a proctored attempt in progress.
 *
 * Deliberately labelled as delayed rather than as "live". Frames arrive on the
 * capture interval, so the still on screen can be twenty seconds old — an
 * instructor who believes they are watching in real time will read a stale
 * frame as the present moment and may act on it.
 */
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { formatDateTime, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, CardHeader, LoadingPanel, SimulatedBadge,
} from '@/components/ui';

const SIGNAL_LABEL: Record<string, string> = {
  no_face: 'No face visible',
  multiple_faces: 'More than one face visible',
  tab_switch: 'Switched away from the tab',
  camera_lost: 'Camera feed stopped',
  permission_revoked: 'Camera permission ended',
};

interface LiveView {
  live: boolean;
  status: string;
  delaySeconds: number;
  startedAt: string;
  latestFrame?: string;
  recentSegments: string[];
  signals: { type: string; atMs: number; detail?: string; source: string }[];
  flagged: boolean;
  simulated?: boolean;
}

export default function ProctoringLivePage() {
  const params = useParams<{ sessionId: string }>();
  const router = useRouter();
  const sessionId = params.sessionId;

  const { data, error, isLoading } = useQuery<LiveView>({
    queryKey: ['proctoring-live', sessionId],
    queryFn: () => api.get<LiveView>(`/v1/proctoring/review/session/${sessionId}/live`),
    // Polled at the capture cadence. Polling faster would return the same
    // frame and only cost signed-URL generation.
    refetchInterval: (query) => (query.state.data?.live === false ? false : 15_000),
    retry: false,
  });

  if (isLoading) return <LoadingPanel label="Opening the session" />;

  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <div className="space-y-4">
        <PageHeader title="Live proctoring" />
        <Callout tone="danger">
          {status === 404
            ? 'That session is not available. It may have ended, the student may not have consented to recording, or live observation may be switched off on this platform.'
            : (error as Error).message}
        </Callout>
        <Button onClick={() => router.push('/instructor/proctoring')}>Back to review</Button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live proctoring"
        description={`Started ${formatDateTime(data.startedAt)} · ${relativeTime(data.startedAt)}`}
      />

      <div className="flex flex-wrap items-center gap-2">
        {data.live
          ? <Badge tone="accent">Recording</Badge>
          : <Badge tone="neutral">Ended — {data.status}</Badge>}
        {data.flagged ? <Badge tone="warn">Flagged for review</Badge> : null}
        {data.simulated ? <SimulatedBadge /> : null}
      </div>

      {/* Said plainly and near the image, because the whole risk of this
          screen is an instructor treating a stale frame as the present. */}
      <Callout tone="primary">
        This is not a real-time feed. The newest frame can be up to
        {' '}{data.delaySeconds} seconds old, and the clips below are the last
        two completed segments. Nothing here is evidence on its own — it flags
        for your judgement and never changes a score.
      </Callout>

      <Card>
        <CardHeader title="Newest frame" />
        <div className="px-5 pb-5">
        {data.latestFrame ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={data.latestFrame}
            alt="Most recent captured frame from the attempt"
            className="w-full max-w-2xl rounded-lg border border-white/10"
          />
        ) : (
          <p className="text-sm text-slate-400">
            No frame has been uploaded yet. The first one arrives once the
            attempt has been running for a capture interval.
          </p>
        )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Recent clips" />
        <div className="px-5 pb-5">
        {data.recentSegments.length ? (
          <div className="space-y-4">
            {data.recentSegments.map((url) => (
              <video key={url} src={url} controls className="w-full max-w-2xl rounded-lg border border-white/10" />
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-400">No completed segments yet.</p>
        )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Signals" />
        <div className="px-5 pb-5">
        {data.signals.length ? (
          <ul className="space-y-2 text-sm">
            {data.signals.map((signal, i) => (
              <li key={`${signal.type}-${signal.atMs}-${i}`} className="flex items-center gap-3">
                <Badge tone={signal.type === 'multiple_faces' ? 'warn' : 'neutral'}>
                  {SIGNAL_LABEL[signal.type] ?? signal.type}
                </Badge>
                <span className="text-slate-400">
                  {Math.round(signal.atMs / 1000)}s in
                  {signal.detail ? ` · ${signal.detail}` : ''}
                  {` · ${signal.source}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-400">Nothing has been flagged in this attempt.</p>
        )}
        </div>
      </Card>

      <Button variant="secondary" onClick={() => router.push('/instructor/proctoring')}>
        Back to review
      </Button>
    </div>
  );
}
