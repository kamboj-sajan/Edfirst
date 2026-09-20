'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useAttempt } from '@/lib/hooks';
import { formatTimestamp, relativeTime } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import {
  Badge, Button, Callout, Card, ErrorNote, LoadingPanel, cx,
} from '@/components/ui';
import { RankedBars, ScoreMeter } from '@/components/charts';
import { SourceRefButton, TutorPanel } from '@/components/workspace';
import { Markdown } from '@/components/viewers';

export default function AttemptResultsPage() {
  const params = useParams<{ attemptId: string }>();
  const router = useRouter();
  const { data, isLoading, error, refetch } = useAttempt(params.attemptId);

  if (isLoading) return <LoadingPanel label="Loading your result" />;
  if (error) return <div className="p-8"><ErrorNote error={error} retry={refetch} /></div>;
  if (!data) return null;

  const { attempt, questions, peerExplanations } = data;
  const scorePct = data.scorePct ?? 0;
  const passed = scorePct >= 60;
  const needsMarking = attempt.responses.some((r) => r.needsReview);

  return (
    <>
      <PageHeader
        breadcrumb={<Link href={`/lectures/${attempt.lectureId}`} className="hover:underline">Back to the lecture</Link>}
        title="Quiz results"
        description={`${attempt.mode === 'qualifying' ? 'Qualifying attempt' : 'Practice attempt'} · submitted ${relativeTime(attempt.submittedAt)}`}
        actions={
          <>
            <Link href={`/lectures/${attempt.lectureId}/quiz?mode=practice`}>
              <Button variant="secondary">Practise again</Button>
            </Link>
            <Link href={`/lectures/${attempt.lectureId}`}><Button variant="primary">Back to study</Button></Link>
          </>
        }
      />

      <div className="mx-auto max-w-4xl space-y-5 px-5 py-6 sm:px-8">
        <Card className={cx('p-6', passed && 'animate-pop')}>
          <div className="flex flex-wrap items-center justify-between gap-5">
            <ScoreMeter
              value={scorePct}
              label={passed ? 'Nicely done' : 'Worth another pass'}
              sublabel={`${attempt.score ?? 0} of ${attempt.maxScore ?? 0} marks`}
              size={104}
            />
            <div className="flex flex-wrap gap-2">
              {attempt.flagged ? (
                <Badge tone="warn" title="An integrity signal was recorded. Your score is unaffected.">
                  Flagged for instructor review
                </Badge>
              ) : null}
              {needsMarking ? <Badge tone="neutral">Some answers await marking</Badge> : null}
              {data.invitedToExplain ? <Badge tone="accent">Invited to explain</Badge> : null}
            </div>
          </div>

          {attempt.flagged ? (
            <Callout tone="neutral" title="About that flag">
              An automated signal during your proctored attempt was passed to your instructor to look at. It does not
              change your score — scoring comes from your answers alone.
            </Callout>
          ) : null}

          {data.invitedToExplain ? (
            <Callout tone="accent" title="You clearly understand this">
              Record a two-minute explanation for the learners who are stuck on it. An instructor reviews it before
              anyone else sees it, and an approved explanation earns points.
              <div className="mt-2">
                <Link href={`/explanations/new?lectureId=${attempt.lectureId}`}>
                  <Button size="sm" variant="secondary">Record an explanation</Button>
                </Link>
              </div>
            </Callout>
          ) : null}
        </Card>

        {attempt.topicBreakdown?.length ? (
          <Card className="p-5">
            <RankedBars
              title="How you did by topic"
              subtitle="Proportion correct in each topic"
              data={attempt.topicBreakdown.map((topic) => ({
                label: topic.topic,
                value: topic.total ? Math.round((topic.correct / topic.total) * 100) : 0,
                caption: `${topic.correct} of ${topic.total} correct`,
              }))}
            />
          </Card>
        ) : null}

        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold text-[var(--ink)]">Every question</h2>

          {questions?.map((question, index) => {
            const response = question.response;
            const correct = response?.correct;
            const chosen = question.options?.find((o) => o.optionId === response?.optionId);
            const answer = question.options?.find((o) => o.optionId === question.correctOptionId);

            return (
              <Card key={question.questionId} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] tabular-nums text-[var(--ink-3)]">{index + 1}</span>
                    <Badge tone={correct ? 'accent' : response?.needsReview ? 'neutral' : 'danger'}>
                      {correct ? 'Correct' : response?.needsReview ? 'Awaiting marking' : 'Incorrect'}
                    </Badge>
                    <Badge tone="neutral">{question.topic}</Badge>
                  </div>
                  <SourceRefButton
                    refValue={question.sourceRef}
                    onNavigate={(ref) => {
                      const query = ref.type === 'page' ? `?page=${ref.page}` : `?t=${ref.timeSec}`;
                      router.push(`/lectures/${ref.lectureId}${query}`);
                    }}
                  />
                </div>

                <p className="mt-2.5 text-[14px] font-medium text-[var(--ink)]">{question.text}</p>

                {question.type === 'mcq' ? (
                  <ul className="mt-3 space-y-1.5">
                    {question.options?.map((option) => {
                      const isAnswer = option.optionId === question.correctOptionId;
                      const isChosen = option.optionId === response?.optionId;
                      return (
                        <li
                          key={option.optionId}
                          className={cx(
                            'rounded-[var(--radius-control)] border px-3.5 py-2 text-[13px]',
                            isAnswer ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                              : isChosen ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--ink)]'
                                : 'border-[var(--line)] text-[var(--ink-2)]',
                          )}
                        >
                          <span className="flex items-center gap-2">
                            {isAnswer ? <span className="text-[var(--accent)]" aria-label="Correct answer">✓</span> : null}
                            {isChosen && !isAnswer ? <span className="text-[var(--danger)]" aria-label="Your answer">✗</span> : null}
                            {option.text}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="mt-3 space-y-2">
                    <div className="rounded-[var(--radius-control)] border border-[var(--line)] px-3.5 py-2.5">
                      <p className="text-[11px] font-medium text-[var(--ink-3)]">Your answer</p>
                      <p className="mt-1 text-[13px] text-[var(--ink-2)]">{response?.text || 'No answer given.'}</p>
                    </div>
                    {question.rubric ? (
                      <div className="rounded-[var(--radius-control)] bg-[var(--surface-2)] px-3.5 py-2.5">
                        <p className="text-[11px] font-medium text-[var(--ink-3)]">A complete answer covers</p>
                        <p className="mt-1 text-[13px] text-[var(--ink-2)]">{question.rubric.mustInclude.join(', ')}</p>
                      </div>
                    ) : null}
                    <p className="text-[12px] text-[var(--ink-3)]">
                      Marked {response?.awarded ?? 0} of {response?.maxScore ?? 0}
                      {response?.needsReview ? ' — sent to an instructor because the marking was not clear-cut.' : ''}
                    </p>
                  </div>
                )}

                {!correct ? (
                  <div className="mt-3 rounded-[var(--radius-control)] border-l-2 border-[var(--primary)] bg-[var(--primary-soft)] px-3.5 py-2.5">
                    <p className="text-[12px] font-semibold text-[var(--ink)]">Why</p>
                    <Markdown className="mt-1 text-[13px]">{question.explanation}</Markdown>
                    {chosen && answer && chosen.optionId !== answer.optionId ? (
                      <p className="mt-1.5 text-[12px] text-[var(--ink-3)]">
                        You chose “{chosen.text}”.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {!correct ? (
                  <details className="mt-3 group">
                    <summary className="cursor-pointer text-[12px] font-medium text-[var(--primary)] hover:underline">
                      Ask the tutor about this
                    </summary>
                    <div className="mt-2 rounded-[var(--radius-control)] border border-[var(--line)] p-3">
                      <TutorPanel courseId={attempt.courseId} lectureId={attempt.lectureId} compact />
                    </div>
                  </details>
                ) : null}

                {!correct && peerExplanations?.some((p) => p.topic === question.topic) ? (
                  <div className="mt-3 rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2.5">
                    <p className="text-[12px] font-semibold text-[var(--ink)]">Another learner explained this</p>
                    {peerExplanations.filter((p) => p.topic === question.topic).slice(0, 1).map((explanation) => (
                      <p key={explanation.explanationId} className="mt-1 text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                        {explanation.transcript?.slice(0, 320) ?? 'A recorded explanation is available.'}
                        {explanation.durationSec ? ` (${formatTimestamp(explanation.durationSec)})` : ''}
                      </p>
                    ))}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </section>
      </div>
    </>
  );
}
