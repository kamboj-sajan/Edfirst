/**
 * Per-question aggregates behind the instructor analytics dashboard.
 * Computed from recorded attempts — never from placeholder values.
 */
import type { Attempt, Question, QuestionAggregate, Quiz } from '../types.js';

export interface QuestionAnalyticsRow {
  questionId: string;
  text: string;
  topic: string;
  difficulty: Question['difficulty'];
  attempts: number;
  correct: number;
  failRatePct: number;
  avgTimeMs: number;
  /** MCQ only. The wrong option students pick most — usually the real
   *  misconception worth addressing in class. */
  topIncorrectOption?: { optionId: string; text: string; count: number };
  sourceRef: Question['sourceRef'];
}

export function aggregateQuestions(quiz: Quiz, attempts: Attempt[]): QuestionAggregate[] {
  const submitted = attempts.filter((a) => a.submittedAt);
  return quiz.questions.map((q) => {
    let count = 0, correct = 0, timeSum = 0;
    const optionCounts: Record<string, number> = {};
    for (const a of submitted) {
      const r = a.responses.find((x) => x.questionId === q.questionId);
      if (!r) continue;
      count += 1;
      if (r.correct) correct += 1;
      timeSum += r.timeSpentMs ?? 0;
      if (r.optionId) optionCounts[r.optionId] = (optionCounts[r.optionId] ?? 0) + 1;
    }
    return {
      quizId: quiz.quizId,
      questionId: q.questionId,
      lectureId: quiz.lectureId,
      courseId: '',
      attempts: count,
      correct,
      avgTimeMs: count ? Math.round(timeSum / count) : 0,
      optionCounts,
      computedAt: new Date().toISOString(),
    };
  });
}

/** Ranked worst-first so the least understood concept is the first thing seen. */
export function rankByFailRate(quiz: Quiz, aggregates: QuestionAggregate[]): QuestionAnalyticsRow[] {
  const byId = new Map(aggregates.map((a) => [a.questionId, a]));
  const rows: QuestionAnalyticsRow[] = quiz.questions.map((q) => {
    const agg = byId.get(q.questionId);
    const attempts = agg?.attempts ?? 0;
    const correct = agg?.correct ?? 0;
    const failRatePct = attempts ? Math.round(((attempts - correct) / attempts) * 1000) / 10 : 0;

    let topIncorrectOption: QuestionAnalyticsRow['topIncorrectOption'];
    if (q.type === 'mcq' && agg) {
      const wrong = Object.entries(agg.optionCounts)
        .filter(([optionId]) => optionId !== q.correctOptionId)
        .sort((a, b) => b[1] - a[1])[0];
      if (wrong) {
        const opt = q.options?.find((o) => o.optionId === wrong[0]);
        if (opt) topIncorrectOption = { optionId: opt.optionId, text: opt.text, count: wrong[1] };
      }
    }

    return {
      questionId: q.questionId,
      text: q.text,
      topic: q.topic,
      difficulty: q.difficulty,
      attempts,
      correct,
      failRatePct,
      avgTimeMs: agg?.avgTimeMs ?? 0,
      topIncorrectOption,
      sourceRef: q.sourceRef,
    };
  });

  return rows.sort((a, b) => b.failRatePct - a.failRatePct || b.attempts - a.attempts);
}
