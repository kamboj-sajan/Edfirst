'use client';

/**
 * Webcam proctoring for a staked attempt.
 *
 * The rules this component is built around:
 *  - Nothing is captured before explicit consent, and the disclosure a student
 *    agreed to is shown in full — not summarised behind a link.
 *  - A visible recording indicator stays on screen for the whole session.
 *  - A camera failure never blocks submitting answers already written. The
 *    session degrades and the instructor is told the feed was lost.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useConfig, useProctoringDisclosure } from '@/lib/hooks';
import { Badge, Button, Callout, Card, Checkbox, Spinner } from './ui';

export interface ProctoringSession {
  sessionId: string;
  consented: boolean;
  recording: boolean;
  degraded?: string;
}

type Signal = { type: 'no_face' | 'multiple_faces' | 'tab_switch' | 'camera_lost' | 'permission_revoked'; atMs: number; durationMs?: number };

/** Consent and device check, shown before a proctored attempt begins. */
export function ProctoringConsent({
  courseId, lectureId, quizId, goalId, onReady, onDecline, required,
}: {
  courseId: string; lectureId: string; quizId: string; goalId?: string;
  onReady: (sessionId: string) => void; onDecline: () => void; required: boolean;
}) {
  const { data: config } = useConfig();
  const { data: disclosure } = useProctoringDisclosure(courseId);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [agreed, setAgreed] = useState(false);
  const [deviceOk, setDeviceOk] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => () => { streamRef.current?.getTracks().forEach((track) => track.stop()); }, []);

  const simulated = config?.mode === 'demo';

  const checkDevice = async () => {
    setError(undefined);
    if (simulated) {
      // Demo mode never opens a camera. Saying so is the point.
      setDeviceOk(true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot capture video. Use a recent Chrome, Edge, Firefox or Safari, or take a non-proctored attempt if the course allows it.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => { /* preview autoplay may be blocked */ });
      }
      setDeviceOk(true);
    } catch (e) {
      const name = (e as { name?: string }).name;
      setError(
        name === 'NotAllowedError'
          ? 'Camera access was declined. You can allow it in your browser’s site settings, or take a non-proctored attempt if the course allows one.'
          : name === 'NotFoundError'
            ? 'No camera was found on this device.'
            : 'The camera could not be started on this device.',
      );
    }
  };

  const begin = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.post<{ session: { sessionId: string } }>('/v1/proctoring/sessions', {
        lectureId, quizId, goalId,
      });
      await api.post(`/v1/proctoring/sessions/${created.session.sessionId}/consent`, {
        consentGranted: true,
        deviceCheckPassed: deviceOk,
        policyVersion: disclosure?.policyVersion ?? config?.proctoring.policyVersion ?? 'unknown',
      });
      onReady(created.session.sessionId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mx-auto max-w-2xl p-6">
      <h1 className="text-lg font-semibold text-[var(--ink)]">Before this attempt begins</h1>
      <p className="mt-1.5 text-[13px] text-[var(--ink-3)]">
        This attempt counts toward a learning commitment, and this course has proctoring{' '}
        {required ? 'switched on' : 'available'}.
      </p>

      <div className="mt-5 space-y-4">
        <Callout tone="neutral" title="What is recorded, and what happens to it">
          <p>{disclosure?.text ?? 'Loading the disclosure…'}</p>
          {disclosure?.neverUsedFor?.length ? (
            <ul className="mt-2 space-y-0.5">
              {disclosure.neverUsedFor.map((item) => (
                <li key={item} className="flex gap-2"><span aria-hidden="true">·</span>{item}</li>
              ))}
            </ul>
          ) : null}
        </Callout>

        {simulated ? (
          <Callout tone="simulated" title="Demo mode: no camera is opened">
            In demo mode EdFirst does not request camera access and records nothing at all. The flow below is shown so
            you can see what a student would agree to, and the instructor review screen uses seeded sample signals.
          </Callout>
        ) : null}

        <div>
          <h2 className="text-[13px] font-semibold text-[var(--ink)]">Device check</h2>
          <p className="mt-1 text-[12px] text-[var(--ink-3)]">
            Check your lighting and framing before the timed attempt starts.
          </p>

          <div className="mt-2.5 flex flex-wrap items-center gap-3">
            <div className="h-28 w-40 overflow-hidden rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface-inset)]">
              {simulated ? (
                <div className="flex h-full items-center justify-center text-center text-[11px] text-[var(--ink-3)]">
                  Camera not opened<br />in demo mode
                </div>
              ) : (
                <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
              )}
            </div>
            <div className="space-y-2">
              <Button variant="secondary" size="sm" onClick={checkDevice}>
                {deviceOk ? 'Check again' : simulated ? 'Simulate device check' : 'Start camera check'}
              </Button>
              {deviceOk ? <Badge tone="accent">Device ready</Badge> : null}
            </div>
          </div>
        </div>

        <Checkbox
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
          label="I have read the above and consent to this attempt being proctored."
          description={`Recordings are deleted automatically after ${disclosure?.retentionDays ?? config?.proctoring.retentionDays ?? 30} days.`}
        />

        {error ? <Callout tone="danger">{error}</Callout> : null}

        <div className="flex flex-wrap gap-2">
          <Button variant="primary" loading={busy} disabled={!agreed || !deviceOk} onClick={begin}>
            Consent and start
          </Button>
          <Button variant="ghost" onClick={onDecline}>
            {required ? 'Cancel this attempt' : 'Continue without proctoring'}
          </Button>
        </div>

        {required ? (
          <p className="text-[12px] text-[var(--ink-3)]">
            This course requires proctoring for staked attempts. You can still take an unlimited number of practice
            attempts, which are never proctored.
          </p>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * Runs the recording for the duration of the attempt.
 *
 * Returns a persistent, plainly-worded indicator. Problems are reported as
 * signals for an instructor to look at, never as an accusation to the student.
 */
export function ProctoringRecorder({ sessionId, active }: { sessionId: string; active: boolean }) {
  const { data: config } = useConfig();
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const sequenceRef = useRef(0);
  const startedAt = useRef(Date.now());
  const pending = useRef<Signal[]>([]);

  const [state, setState] = useState<'starting' | 'recording' | 'degraded'>('starting');
  const [note, setNote] = useState<string | undefined>();

  const simulated = config?.mode === 'demo';

  const flushSignals = useCallback(async () => {
    if (!pending.current.length) return;
    const signals = pending.current.splice(0, pending.current.length);
    try {
      await api.post(`/v1/proctoring/sessions/${sessionId}/signals`, { signals });
    } catch {
      // A dropped signal batch must never interrupt the attempt.
    }
  }, [sessionId]);

  const addSignal = useCallback((signal: Signal) => {
    pending.current.push(signal);
    if (pending.current.length >= 5) void flushSignals();
  }, [flushSignals]);

  // Tab switching is observable without a camera, and is recorded either way.
  useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      if (document.hidden) addSignal({ type: 'tab_switch', atMs: Date.now() - startedAt.current });
    };
    document.addEventListener('visibilitychange', onVisibility);
    const timer = setInterval(() => { void flushSignals(); }, 15000);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(timer);
      void flushSignals();
    };
  }, [active, addSignal, flushSignals]);

  useEffect(() => {
    if (!active || simulated) {
      if (simulated) setState('recording');
      return;
    }
    let cancelled = false;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;

        // Losing the camera mid-attempt is a signal, not a reason to stop.
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          addSignal({ type: 'camera_lost', atMs: Date.now() - startedAt.current });
          setState('degraded');
          setNote('The camera feed stopped. Your answers are unaffected — keep going and submit as normal.');
        });

        const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
          .find((type) => MediaRecorder.isTypeSupported(type));
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        recorderRef.current = recorder;

        recorder.ondataavailable = async (event) => {
          if (!event.data.size) return;
          const sequence = sequenceRef.current++;
          try {
            const signed = await api.post<{ url: string }>(`/v1/proctoring/sessions/${sessionId}/upload`, {
              kind: 'segment', contentType: event.data.type || 'video/webm',
              bytes: event.data.size, sequence,
            });
            await fetch(signed.url, {
              method: 'PUT',
              headers: { 'content-type': event.data.type || 'video/webm' },
              body: event.data,
            });
          } catch {
            setState('degraded');
            setNote('A recording segment could not be uploaded. Your answers are unaffected.');
          }
        };

        recorder.start((config?.proctoring.segmentSeconds ?? 30) * 1000);
        setState('recording');
      } catch {
        addSignal({ type: 'permission_revoked', atMs: Date.now() - startedAt.current });
        setState('degraded');
        setNote('Camera access ended. You can still answer and submit; your instructor will see that the feed stopped.');
      }
    })();

    return () => {
      cancelled = true;
      try { recorderRef.current?.stop(); } catch { /* already stopped */ }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, [active, simulated, sessionId, addSignal, config?.proctoring.segmentSeconds]);

  useEffect(() => {
    if (active) return;
    // The attempt finished: stop capture and close the session.
    try { recorderRef.current?.stop(); } catch { /* already stopped */ }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    void flushSignals().then(() => api.post(`/v1/proctoring/sessions/${sessionId}/end`).catch(() => {}));
  }, [active, sessionId, flushSignals]);

  if (!active) return null;

  return (
    <div className="sticky top-0 z-20 -mx-4 mb-4 border-b border-[var(--line)] bg-[var(--surface)] px-4 py-2.5 sm:-mx-6 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex items-center gap-2 text-[12px] font-medium text-[var(--ink)]">
          <span
            className={state === 'recording' ? 'animate-recording h-2.5 w-2.5 rounded-full bg-[var(--danger)]' : 'h-2.5 w-2.5 rounded-full bg-[var(--ink-3)]'}
            aria-hidden="true"
          />
          {state === 'starting' ? 'Starting the recording…'
            : state === 'degraded' ? 'Recording interrupted'
              : simulated ? 'Proctoring simulated — nothing is being recorded'
                : 'Recording for integrity review'}
        </span>
        {simulated ? <Badge tone="simulated">Demo</Badge> : null}
        {state === 'starting' ? <Spinner size={13} /> : null}
        <span className="ml-auto text-[11px] text-[var(--ink-3)]">
          Your score comes from your answers alone.
        </span>
      </div>
      {note ? <p className="mt-1.5 text-[11px] text-[var(--warn)]">{note}</p> : null}
    </div>
  );
}
