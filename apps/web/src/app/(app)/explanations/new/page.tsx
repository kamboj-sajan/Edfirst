'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { api, uploadToSignedUrl } from '@/lib/api';
import { useLecture, useQuizMeta } from '@/lib/hooks';
import { formatTimestamp } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, Field, Input, LoadingPanel, ProgressBar, Select, useToast,
} from '@/components/ui';

function Recorder() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const lectureId = params.get('lectureId') ?? '';

  const { data: lecture } = useLecture(lectureId);
  const { data: meta } = useQuizMeta(lectureId);

  const videoRef = useRef<HTMLVideoElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);

  const [topic, setTopic] = useState('');
  const [state, setState] = useState<'idle' | 'recording' | 'preview'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | undefined>();
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const startRecording = async () => {
    setError(undefined);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser cannot record video. You can upload a file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640 }, audio: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        await videoRef.current.play().catch(() => {});
      }
      chunks.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
      recorder.onstop = () => {
        const recorded = new Blob(chunks.current, { type: 'video/webm' });
        setBlob(recorded);
        setPreviewUrl(URL.createObjectURL(recorded));
        setState('preview');
        streamRef.current?.getTracks().forEach((track) => track.stop());
      };
      recorder.start();
      recorderRef.current = recorder;
      startedAt.current = Date.now();
      setState('recording');

      const timer = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt.current) / 1000);
        setSeconds(elapsed);
        // Two minutes is the brief; stop automatically rather than nagging.
        if (elapsed >= 150) { clearInterval(timer); recorder.stop(); }
      }, 500);
    } catch {
      setError('Camera or microphone access was declined. You can upload a recording instead.');
    }
  };

  const submit = async () => {
    if (!blob || !topic) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await api.post<{
        explanation: { explanationId: string };
        upload: { url: string; method: string; headers: Record<string, string> };
      }>('/v1/peer', {
        lectureId, topic, contentType: blob.type || 'video/webm',
        bytes: blob.size, durationSec: Math.max(5, seconds),
      });
      await uploadToSignedUrl(created.upload, blob, setProgress);
      await api.post(`/v1/peer/${created.explanation.explanationId}/complete`);
      toast('Submitted for review.', 'accent');
      router.push(`/lectures/${lectureId}?tab=discussion`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!lectureId) {
    return <div className="p-8"><Callout tone="warn">Open this from a lecture you have just done well on.</Callout></div>;
  }

  return (
    <>
      <PageHeader
        breadcrumb={<Link href={`/lectures/${lectureId}`} className="hover:underline">{lecture?.lecture.title ?? 'Lecture'}</Link>}
        title="Explain it to someone else"
        description="Around two minutes. An instructor reviews it before any other learner sees it."
      />

      <div className="mx-auto max-w-2xl space-y-4 px-5 py-6 sm:px-8">
        <Card className="space-y-4 p-5">
          <Field label="Which topic?" required>
            {(id) => (
              <Select id={id} value={topic} onChange={(event) => setTopic(event.target.value)}>
                <option value="">Choose a topic</option>
                {(meta?.topics ?? []).map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            )}
          </Field>

          <div className="overflow-hidden rounded-[var(--radius-control)] bg-black">
            {state === 'preview' && previewUrl ? (
              <video src={previewUrl} controls className="aspect-video w-full" />
            ) : (
              <video ref={videoRef} playsInline muted className="aspect-video w-full" />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {state === 'idle' ? (
              <Button variant="primary" onClick={startRecording} disabled={!topic}>Start recording</Button>
            ) : null}
            {state === 'recording' ? (
              <>
                <Button variant="danger" onClick={() => recorderRef.current?.stop()}>Stop</Button>
                <Badge tone="danger">
                  <span className="animate-recording mr-1 inline-block h-2 w-2 rounded-full bg-current" aria-hidden="true" />
                  {formatTimestamp(seconds)} / 2:30
                </Badge>
              </>
            ) : null}
            {state === 'preview' ? (
              <>
                <Button variant="primary" loading={busy} onClick={submit}>Submit for review</Button>
                <Button variant="ghost" onClick={() => { setState('idle'); setBlob(null); setSeconds(0); }}>
                  Record again
                </Button>
              </>
            ) : null}
          </div>

          <Field label="Or upload a recording" hint="Useful if your browser cannot capture video.">
            {(id) => (
              <Input
                id={id}
                type="file"
                accept="video/*"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  setBlob(file);
                  setPreviewUrl(URL.createObjectURL(file));
                  setSeconds(90);
                  setState('preview');
                }}
                className="file:mr-3 file:rounded-md file:border-0 file:bg-[var(--surface-3)] file:px-3 file:py-1.5 file:text-[12px]"
              />
            )}
          </Field>

          {busy ? <ProgressBar value={progress * 100} label="Uploading" tone="primary" /> : null}
          {error ? <Callout tone="danger">{error}</Callout> : null}
        </Card>

        <Callout tone="neutral" title="What happens next">
          Your recording is transcribed and queued for review. Once an instructor approves it, it appears beside the
          questions it helps with, and you receive points — once, on approval.
        </Callout>
      </div>
    </>
  );
}

export default function NewExplanationPage() {
  return <Suspense fallback={<LoadingPanel />}><Recorder /></Suspense>;
}
