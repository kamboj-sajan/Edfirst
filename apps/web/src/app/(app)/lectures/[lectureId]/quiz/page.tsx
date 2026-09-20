'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  useGoals, useLecture, useQuizMeta, useSaveAttempt, useStartAttempt, useSubmitAttempt,
} from '@/lib/hooks';
import type { Question } from '@/lib/types';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, ErrorNote, LoadingPanel, ProgressBar, Textarea, cx, useToast,
} from '@/components/ui';
import { ProctoringConsent, ProctoringRecorder } from '@/components/proctoring';

interface Answer { optionId?: string; text?: string; timeSpentMs: number }

function QuizRunner() {
  const params = useParams<{ lectureId: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const toast = useToast();

  const lectureId = params.lectureId;
  const mode = search.get('mode') === 'qualifying' ? 'qualifying' : 'practice';
  const goalId = search.get('goalId') ?? undefined;

  const { data: lecture } = useLecture(lectureId);
  const { data: meta, isLoading, error } = useQuizMeta(lectureId);
  const { data: goals } = useGoals();
  const start = useStartAttempt();

  const [phase, setPhase] = useState<'intro' | 'consent' | 'running'>('intro');
  const [proctoringSessionId, setProctoringSessionId] = useState<string | undefined>();
  const [attemptId, setAttemptId] = useState<string | undefined>();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [submitting, setSubmitting] = useState(false);

  const save = useSaveAttempt(attemptId ?? '');
  const submit = useSubmitAttempt(attemptId ?? '');
  const questionShownAt = useRef(Date.now());
  const submissionId = useRef(`sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const proctoringPolicy = meta?.proctoring.policy ?? 'disabled';
  const needsProctoring = mode === 'qualifying' && proctoringPolicy !== 'disabled';
  const relevantGoal = goals?.find((goal) => goal.goalId === goalId);

  // Autosave, so a reload or a lost connection does not cost answers.
  useEffect(() => {
    if (!attemptId || phase !== 'running') return;
    const timer = setInterval(() => {
      save.mutate(Object.entries(answers).map(([questionId, answer]) => ({ questionId, ...answer })));
    }, 12000);
    return () => clearInterval(timer);
  }, [attemptId, answers, phase, save]);

  const beginAttempt = async (sessionId?: string) => {
    if (!meta) return;
    const result = await start.mutateAsync({
      quizId: meta.quizId, mode, goalId, proctoringSessionId: sessionId,
    });
    setAttemptId(result.attempt.attemptId);
    setQuestions(result.questions);
    setPhase('running');
    questionShownAt.current = Date.now();
    if (sessionId) {
      await api.post(`/v1/proctoring/sessions/${sessionId}/attempt`, { attemptId: result.attempt.attemptId })
        .catch(() => { /* the attempt still stands; the link is reported by the recorder */ });
    }
  };

  if (isLoading) return <LoadingPanel label="Loading quiz" />;
  if (error) return <div className="p-8"><ErrorNote error={error} /></div>;
  if (!meta) return null;

  /* ----------------------------------------------------------- intro */
  if (phase === 'intro') {
    return (
      <>
        <PageHeader
          breadcrumb={<Link href={`/lectures/${lectureId}`} className="hover:underline">{lecture?.lecture.title ?? 'Lecture'}</Link>}
          title={mode === 'qualifying' ? 'Qualifying attempt' : 'Practice quiz'}
        />
        <div className="mx-auto max-w-2xl px-5 py-6 sm:px-8">
          <Card className="p-6">
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">
              {meta.questionCount} question{meta.questionCount === 1 ? '' : 's'}
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--ink-2)]">
              {mode === 'qualifying'
                ? 'This attempt can count toward a learning commitment. Answers are graded on the server and the result is recorded against the frozen version of this quiz.'
                : 'Practice attempts are unlimited and never count toward a commitment. Your responses are saved as you go.'}
            </p>

            {meta.topics.length ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {meta.topics.map((topic) => <Badge key={topic} tone="neutral">{topic}</Badge>)}
              </div>
            ) : null}

            {needsProctoring ? (
              <Callout
                tone={proctoringPolicy === 'required' ? 'warn' : 'neutral'}
                title={proctoringPolicy === 'required' ? 'This course requires proctoring here' : 'Proctoring is available'}
              >
                <p>
                  {proctoringPolicy === 'required'
                    ? 'Attempts tied to a staked commitment on this course are proctored. You will be asked to consent, and shown exactly what is recorded, before anything starts.'
                    : 'You may take this attempt with webcam proctoring, or without it.'}
                </p>
              </Callout>
            ) : null}

            {relevantGoal ? (
              <Callout tone="primary" title="Counts toward your commitment">
                <p>
                  {relevantGoal.terms.type === 'min_quiz_score'
                    ? `You need at least ${relevantGoal.terms.minScorePct}% on this quiz.`
                    : `This lecture is part of a commitment covering ${relevantGoal.terms.lectureIds.length} lectures.`}
                  {' '}Up to {relevantGoal.terms.maxQualifyingAttempts} qualifying attempts are permitted.
                </p>
              </Callout>
            ) : null}

            {start.isError ? <Callout tone="danger">{(start.error as Error).message}</Callout> : null}

            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                variant="primary"
                size="lg"
                loading={start.isPending}
                onClick={() => (needsProctoring ? setPhase('consent') : beginAttempt())}
              >
                {needsProctoring ? 'Continue' : 'Start'}
              </Button>
              <Link href={`/lectures/${lectureId}`}><Button variant="ghost" size="lg">Back to the lecture</Button></Link>
            </div>
          </Card>
        </div>
      </>
    );
  }

  /* --------------------------------------------------------- consent */
  if (phase === 'consent') {
    return (
      <div className="px-5 py-6 sm:px-8">
        <ProctoringConsent
          courseId={lecture?.course.courseId ?? ''}
          lectureId={lectureId}
          quizId={meta.quizId}
          goalId={goalId}
          required={proctoringPolicy === 'required'}
          onReady={(sessionId) => { setProctoringSessionId(sessionId); void beginAttempt(sessionId); }}
          onDecline={() => {
            if (proctoringPolicy === 'required') { router.push(`/lectures/${lectureId}`); return; }
            void beginAttempt();
          }}
        />
      </div>
    );
  }

  /* --------------------------------------------------------- running */
  const question = questions[index];
  const answered = Object.keys(answers).length;

  const record = (patch: Partial<Answer>) => {
    if (!question) return;
    const spent = Date.now() - questionShownAt.current;
    setAnswers((current) => ({
      ...current,
      [question.questionId]: {
        ...current[question.questionId],
        ...patch,
        timeSpentMs: (current[question.questionId]?.timeSpentMs ?? 0) + spent,
      },
    }));
    questionShownAt.current = Date.now();
  };

  const go = (next: number) => {
    record({});
    setIndex(Math.max(0, Math.min(questions.length - 1, next)));
  };

  const finish = async () => {
    record({});
    setSubmitting(true);
    try {
      const payload = Object.entries(answers).map(([questionId, answer]) => ({ questionId, ...answer }));
      const result = await submit.mutateAsync({ submissionId: submissionId.current, responses: payload });
      toast(result.duplicate ? 'Already submitted — showing your result.' : 'Submitted.', 'accent');
      router.push(`/attempts/${result.attempt.attemptId}`);
    } catch (e) {
      toast((e as Error).message, 'danger');
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      {proctoringSessionId ? (
        <ProctoringRecorder sessionId={proctoringSessionId} active={phase === 'running' && !submitting} />
      ) : null}

      <div className="mb-4">
        <ProgressBar
          value={questions.length ? ((index + 1) / questions.length) * 100 : 0}
          label={`Question ${index + 1} of ${questions.length} · ${answered} answered`}
          tone="primary"
          showValue={false}
        />
      </div>

      {question ? (
        <Card className="animate-rise p-6" key={question.questionId}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">{question.topic}</Badge>
            <Badge tone="neutral">{question.difficulty}</Badge>
            <Badge tone="neutral">{question.type === 'mcq' ? 'Choose one' : 'Short answer'}</Badge>
          </div>

          <h2 className="mt-3 text-[16px] font-medium leading-relaxed text-[var(--ink)]">{question.text}</h2>

          {question.type === 'mcq' ? (
            <fieldset className="mt-4 space-y-2">
              <legend className="sr-only">Answer options</legend>
              {question.options?.map((option) => {
                const selected = answers[question.questionId]?.optionId === option.optionId;
                return (
                  <label
                    key={option.optionId}
                    className={cx(
                      'flex cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border px-4 py-3 transition-colors',
                      selected
                        ? 'border-[var(--primary)] bg-[var(--primary-soft)]'
                        : 'border-[var(--line-strong)] hover:bg-[var(--surface-2)]',
                    )}
                  >
                    <input
                      type="radio"
                      name={question.questionId}
                      value={option.optionId}
                      checked={selected}
                      onChange={() => record({ optionId: option.optionId })}
                      className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
                    />
                    <span className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">{option.text}</span>
                  </label>
                );
              })}
            </fieldset>
          ) : (
            <div className="mt-4">
              <Textarea
                rows={6}
                value={answers[question.questionId]?.text ?? ''}
                onChange={(event) => setAnswers((current) => ({
                  ...current,
                  [question.questionId]: {
                    ...current[question.questionId],
                    text: event.target.value,
                    timeSpentMs: current[question.questionId]?.timeSpentMs ?? 0,
                  },
                }))}
                placeholder="Answer in your own words."
                aria-label="Your answer"
              />
              <p className="mt-1.5 text-[11px] text-[var(--ink-3)]">
                Short answers are marked against a rubric. Anything borderline goes to an instructor rather than being
                guessed at.
              </p>
            </div>
          )}
        </Card>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => go(index - 1)} disabled={index === 0}>← Previous</Button>
        {index < questions.length - 1 ? (
          <Button variant="secondary" onClick={() => go(index + 1)}>Next →</Button>
        ) : null}
        <Button
          variant="primary"
          className="ml-auto"
          loading={submitting}
          onClick={finish}
        >
          Submit {answered < questions.length ? `(${questions.length - answered} unanswered)` : ''}
        </Button>
      </div>

      {/* A compact question map, so jumping back is one click. */}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {questions.map((q, i) => {
          const done = !!answers[q.questionId]?.optionId || !!answers[q.questionId]?.text;
          return (
            <button
              key={q.questionId}
              type="button"
              onClick={() => go(i)}
              aria-label={`Question ${i + 1}${done ? ', answered' : ''}`}
              aria-current={i === index ? 'true' : undefined}
              className={cx(
                'h-7 w-7 rounded-md border text-[11px] font-medium tabular-nums transition-colors',
                i === index ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-ink)]'
                  : done ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--line-strong)] text-[var(--ink-3)] hover:bg-[var(--surface-2)]',
              )}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function QuizPage() {
  return (
    <Suspense fallback={<LoadingPanel />}>
      <QuizRunner />
    </Suspense>
  );
}
