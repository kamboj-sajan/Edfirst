'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, checksumOf, uploadToSignedUrl } from '@/lib/api';
import { useConfig, useCourses, useCreateCourse, useMe } from '@/lib/hooks';
import { formatBytes } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Button, Callout, Card, CardHeader, Field, Input, ProgressBar, Select, Textarea,
  useToast,
} from '@/components/ui';

type Mode = 'file' | 'text';

export default function NewCoursePage() {
  const router = useRouter();
  const toast = useToast();
  const { data: config } = useConfig();
  const { data: me } = useMe();
  const { data: courses } = useCourses();
  const createCourse = useCreateCourse();

  const isInstructor = me?.profile.role === 'instructor' || me?.profile.role === 'admin';

  const [target, setTarget] = useState<'new' | string>('new');
  const [course, setCourse] = useState({ title: '', description: '', visibility: 'private', proctoringPolicy: 'optional' });
  const [mode, setMode] = useState<Mode>('file');
  const [lecture, setLecture] = useState({ title: '', description: '', sourceLanguage: 'en' });
  const [body, setBody] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const writable = (courses ?? []).filter((c) => c.ownerId === me?.profile.userId || (!c.personal && isInstructor));

  const sourceType = file
    ? (config?.upload.allowedPdfTypes.includes(file.type) ? 'pdf' : 'video')
    : 'pdf';
  const limit = sourceType === 'pdf' ? config?.upload.maxPdfBytes : config?.upload.maxVideoBytes;
  const tooBig = !!file && !!limit && file.size > limit;
  const wrongType = !!file && !!config
    && ![...config.upload.allowedPdfTypes, ...config.upload.allowedVideoTypes].includes(file.type);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(undefined);
    setBusy(true);
    setProgress(0);

    try {
      // 1. Resolve the course.
      let courseId = target;
      if (target === 'new') {
        const created = await createCourse.mutateAsync({
          title: course.title,
          description: course.description,
          visibility: isInstructor ? course.visibility : 'private',
          personal: !isInstructor,
          proctoringPolicy: course.proctoringPolicy,
          language: lecture.sourceLanguage,
        });
        courseId = created.course.courseId;
      }

      // 2. A written lesson skips the upload entirely.
      if (mode === 'text') {
        const result = await api.post<{ lecture: { lectureId: string } }>('/v1/uploads/text', {
          courseId, title: lecture.title, description: lecture.description,
          sourceLanguage: lecture.sourceLanguage, body,
        });
        toast('Lesson created. Processing has started.', 'accent');
        router.push(`/lectures/${result.lecture.lectureId}`);
        return;
      }

      if (!file) throw new Error('Choose a file to upload.');

      // 3. Ask for a signed URL, upload straight to storage, then report done.
      const checksum = await checksumOf(file);
      const created = await api.post<{
        lecture: { lectureId: string };
        upload: { url: string; method: string; headers: Record<string, string> };
      }>('/v1/uploads', {
        courseId,
        title: lecture.title || file.name.replace(/\.[^.]+$/, ''),
        description: lecture.description,
        sourceLanguage: lecture.sourceLanguage,
        sourceType,
        fileName: file.name,
        contentType: file.type,
        bytes: file.size,
        checksum,
      });

      await uploadToSignedUrl(created.upload, file, setProgress);
      await api.post('/v1/uploads/complete', { lectureId: created.lecture.lectureId, checksum });

      toast('Uploaded. Processing has started.', 'accent');
      router.push(`/lectures/${created.lecture.lectureId}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Add learning material"
        description="Upload a lecture, or write one. EdFirst extracts the content, builds an outline, then generates notes and a quiz from it."
      />

      <form onSubmit={submit} className="mx-auto max-w-3xl space-y-5 px-5 py-6 sm:px-8">
        <Card>
          <CardHeader title="Where should this go?" />
          <div className="space-y-4 px-5 pb-5">
            <Field label="Course">
              {(id) => (
                <Select id={id} value={target} onChange={(event) => setTarget(event.target.value)}>
                  <option value="new">Create a new course</option>
                  {writable.map((c) => (
                    <option key={c.courseId} value={c.courseId}>{c.title}</option>
                  ))}
                </Select>
              )}
            </Field>

            {target === 'new' ? (
              <div className="space-y-4 rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface-2)] p-4">
                <Field label="Course title" required>
                  {(id) => (
                    <Input id={id} required value={course.title} placeholder="e.g. Introduction to Statistics"
                      onChange={(e) => setCourse((c) => ({ ...c, title: e.target.value }))} />
                  )}
                </Field>
                <Field label="Description">
                  {(id) => (
                    <Textarea id={id} value={course.description} rows={2}
                      onChange={(e) => setCourse((c) => ({ ...c, description: e.target.value }))} />
                  )}
                </Field>

                {isInstructor ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Who can see it" hint="Private courses are visible only to you.">
                      {(id) => (
                        <Select id={id} value={course.visibility}
                          onChange={(e) => setCourse((c) => ({ ...c, visibility: e.target.value }))}>
                          <option value="private">Only me</option>
                          <option value="enrolled">Enrolled students</option>
                          <option value="public">Anyone signed in</option>
                        </Select>
                      )}
                    </Field>
                    <Field label="Proctoring" hint="Applies only to quiz attempts tied to a staked commitment.">
                      {(id) => (
                        <Select id={id} value={course.proctoringPolicy}
                          onChange={(e) => setCourse((c) => ({ ...c, proctoringPolicy: e.target.value }))}>
                          <option value="disabled">Disabled</option>
                          <option value="optional">Optional</option>
                          <option value="required">Required</option>
                        </Select>
                      )}
                    </Field>
                  </div>
                ) : (
                  <Callout tone="neutral">
                    Your course will be private to you. Material you upload here is never visible to anyone else.
                  </Callout>
                )}
              </div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardHeader title="The material" />
          <div className="space-y-4 px-5 pb-5">
            <div className="flex gap-2" role="radiogroup" aria-label="Material type">
              {([['file', 'Upload a file'], ['text', 'Write a lesson']] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  onClick={() => setMode(value)}
                  className={
                    'flex-1 rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] font-medium transition-colors ' +
                    (mode === value
                      ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]'
                      : 'border-[var(--line-strong)] text-[var(--ink-2)] hover:bg-[var(--surface-2)]')
                  }
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Lecture title" required={mode === 'text'}>
                {(id) => (
                  <Input id={id} value={lecture.title} required={mode === 'text'}
                    placeholder={mode === 'file' ? 'Defaults to the file name' : 'e.g. Reading a box plot'}
                    onChange={(e) => setLecture((l) => ({ ...l, title: e.target.value }))} />
                )}
              </Field>
              <Field label="Source language">
                {(id) => (
                  <Select id={id} value={lecture.sourceLanguage}
                    onChange={(e) => setLecture((l) => ({ ...l, sourceLanguage: e.target.value }))}>
                    {(config?.languages ?? [{ code: 'en', label: 'English', nativeLabel: 'English' }]).map((l) => (
                      <option key={l.code} value={l.code}>{l.label}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            <Field label="Description">
              {(id) => (
                <Textarea id={id} rows={2} value={lecture.description}
                  onChange={(e) => setLecture((l) => ({ ...l, description: e.target.value }))} />
              )}
            </Field>

            {mode === 'file' ? (
              <Field
                label="File"
                required
                hint={config
                  ? `PDF up to ${formatBytes(config.upload.maxPdfBytes)}, or video up to ${formatBytes(config.upload.maxVideoBytes)}.`
                  : undefined}
                error={tooBig ? `That file is ${formatBytes(file!.size)}, over the limit.`
                  : wrongType ? 'That file type is not supported here.' : undefined}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="file"
                    required
                    accept={config ? [...config.upload.allowedPdfTypes, ...config.upload.allowedVideoTypes].join(',') : undefined}
                    onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                    className="file:mr-3 file:rounded-md file:border-0 file:bg-[var(--surface-3)] file:px-3 file:py-1.5 file:text-[12px]"
                  />
                )}
              </Field>
            ) : (
              <Field label="Lesson text" required hint="Markdown headings become the outline’s sections.">
                {(id) => (
                  <Textarea id={id} required minLength={40} rows={12} value={body}
                    placeholder={'# Topic\n\nWrite the lesson here.\n\n## A section\n\nThe median is the middle value of the sorted data.'}
                    onChange={(event) => setBody(event.target.value)} className="font-mono text-[13px]" />
                )}
              </Field>
            )}

            {busy && mode === 'file' ? (
              <ProgressBar value={progress * 100} label="Uploading" tone="primary" />
            ) : null}

            {config?.mode === 'demo' && mode === 'file' && sourceType === 'video' ? (
              <Callout tone="warn" title="Video in demo mode">
                Demo mode has no speech recognition. Upload a <code>.vtt</code> or <code>.srt</code> transcript
                beside the video, or switch to connected mode. Without one, transcription is reported as failed
                rather than silently skipped.
              </Callout>
            ) : null}

            {error ? <Callout tone="danger">{error}</Callout> : null}
          </div>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.back()}>Cancel</Button>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={tooBig || wrongType}>
            {mode === 'file' ? 'Upload and process' : 'Create and process'}
          </Button>
        </div>
      </form>
    </>
  );
}
